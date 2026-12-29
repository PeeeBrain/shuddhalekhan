import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import type { RecordingOptions } from '../audio-capture';
import { enumerateDevices } from '../audio-capture';

const originalMediaDevices = navigator.mediaDevices;
const originalElectronAPI = window.electronAPI;

afterEach(() => {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: originalMediaDevices,
  });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    writable: true,
    value: originalElectronAPI,
  });
});

/** Collects what main would spool; asserts chunks arrive contiguously from 0. */
function recorder(extra: Partial<RecordingOptions> = {}) {
  const chunks: Uint8Array[] = [];
  const options: RecordingOptions = {
    onSpoolChunk: async (sequence, pcm) => {
      expect(sequence).toBe(chunks.length);
      chunks.push(pcm);
    },
    ...extra,
  };
  return {
    options,
    chunks,
    samples: () => chunks.flatMap((chunk) => Array.from(new Int16Array(chunk.buffer))),
  };
}

const pcm16 = (...sources: Float32Array[]) => sources.flatMap((source) => Array.from(source,
  (sample) => Math.trunc(sample < 0 ? sample * 0x8000 : sample * 0x7fff)));

describe('enumerateDevices', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: mock(async () => ({
          getTracks: () => [{ stop: mock() }],
        })),
        enumerateDevices: mock(async () => [
          { deviceId: 'default', label: 'Default Mic', kind: 'audioinput' },
          { deviceId: 'speaker', label: 'Speaker', kind: 'audiooutput' },
          { deviceId: 'mic-2', label: 'USB Mic', kind: 'audioinput' },
        ]),
      },
    });
  });

  it('requests permission first so device labels are available and filters inputs', async () => {
    await expect(enumerateDevices()).resolves.toEqual([
      { deviceId: 'default', label: 'Default Mic', kind: 'audioinput' },
      { deviceId: 'mic-2', label: 'USB Mic', kind: 'audioinput' },
    ]);
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith({ audio: true });
  });
});

type PortMessage = { type: 'audio'; samples: Float32Array } | { type: 'started'; samples: Float32Array; late: number }
  | { type: 'stopped' } | { type: 'overflow' };

/**
 * Fake Web Audio graph. The worklet port behaves like the real one: messages
 * are delivered asynchronously and in order, and `queued` audio (captured but
 * not yet delivered when stop is requested) arrives before the stop ack.
 */
function installAudio(acknowledgeStop = true, sampleRate = 16_000) {
  const stopTrack = mock();
  const disconnect = mock();
  const close = mock(async () => undefined);
  const closePort = mock();
  let contextState: AudioContextState = 'running';
  const resume = mock(async () => { contextState = 'running'; });
  const send = mock();
  const nodes: Array<{
    onprocessorerror: ((event: Event) => void) | null;
    port: { onmessage: ((event: { data: PortMessage }) => void) | null };
  }> = [];
  const queued: Float32Array[] = [];
  /** What the worklet heard while idle; `start` hands out its newest frames. */
  let ring: Float32Array = new Float32Array(0);
  /** The physical device behind the system default; new tracks open on it. */
  let defaultMic = 'mic-a';
  class MicrophoneTrack extends EventTarget {
    readyState = 'live';
    readonly label = `Default - ${defaultMic}`;
    stop() { this.readyState = 'ended'; stopTrack(); }
    disconnect() { this.readyState = 'ended'; this.dispatchEvent(new Event('ended')); }
  }
  const tracks: MicrophoneTrack[] = [];
  let credits = 0;
  let moduleGate: Promise<void> = Promise.resolve();
  const stream = () => {
    const track = new MicrophoneTrack();
    tracks.push(track);
    return { getTracks: () => [track], getAudioTracks: () => [track] };
  };
  const getUserMedia = mock(async () => stream());

  const deliver = (data: PortMessage) => nodes.at(-1)?.port.onmessage?.({ data });

  Object.defineProperty(window, 'electronAPI', { configurable: true, writable: true, value: { send } });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    writable: true,
    value: Object.assign(new EventTarget(), {
      getUserMedia,
      // Chromium on Windows reports one groupId for every input, so it can't tell mics apart.
      enumerateDevices: mock(async () => [{ kind: 'audioinput', deviceId: 'default', groupId: 'all', label: `Default - ${defaultMic}` }]),
    }),
  });
  Object.defineProperty(globalThis, 'AudioContext', {
    configurable: true,
    writable: true,
    value: mock(function AudioContext() {
      return {
        sampleRate,
        currentTime: 2,
        get state() { return contextState; },
        resume,
        audioWorklet: { addModule: mock(() => moduleGate) },
        createMediaStreamSource: mock(() => ({ connect: mock(), disconnect })),
        // A mic holding one 300 Hz tone, so the pill's bands have something to find.
        createAnalyser: mock(() => ({
          fftSize: 512,
          frequencyBinCount: 256,
          context: { sampleRate: 16_000 },
          connect: mock(),
          getFloatFrequencyData: (db: Float32Array) => {
            db.fill(-120);
            db[Math.round(300 / (16_000 / 512))] = -30;
          },
        })),
        close,
      };
    }),
  });
  Object.defineProperty(globalThis, 'AudioWorkletNode', {
    configurable: true,
    writable: true,
    value: mock(function AudioWorkletNode() {
      const node = {
        onprocessorerror: null as ((event: Event) => void) | null,
        port: {
          close: closePort,
          onmessage: null as ((event: { data: PortMessage }) => void) | null,
          postMessage: (message: { type: string; preRollFrames?: number; pressFrame?: number | null }) => {
            if (message.type === 'credit') credits += 1;
            if (message.type === 'start') {
              const samples = ring.slice(Math.max(0, ring.length - (message.preRollFrames ?? 0)));
              ring = new Float32Array(0);
              void Promise.resolve().then(() => deliver({ type: 'started', samples, late: 0 }));
              return;
            }
            if (message.type !== 'stop') return;
            if (!acknowledgeStop) return;
            void Promise.resolve().then(() => {
              for (const samples of queued.splice(0)) deliver({ type: 'audio', samples });
              deliver({ type: 'stopped' });
            });
          },
        },
        disconnect,
      };
      nodes.push(node);
      return node;
    }),
  });

  return {
    stopTrack,
    disconnect,
    close,
    closePort,
    resume,
    suspendContext: () => { contextState = 'suspended'; },
    getUserMedia,
    nodes,
    disconnectMic: () => tracks.at(-1)?.disconnect(),
    /** The OS device list changed, with the system default now on `mic`. */
    changeDevices: (mic: string) => {
      defaultMic = mic;
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    },
    /** Audio the worklet captured but has not delivered yet. */
    queued,
    hearWhileIdle: (samples: Float32Array) => { ring = samples; },
    tracks,
    emit: (samples: Float32Array) => deliver({ type: 'audio', samples }),
    overflow: () => deliver({ type: 'overflow' }),
    /** Credits returned to the worklet so far. */
    credits: () => credits,
    holdMic: () => {
      let resolve: () => void = () => undefined;
      getUserMedia.mockImplementationOnce(() => new Promise((done) => {
        resolve = () => done(stream());
      }));
      return () => resolve();
    },
    holdModule: () => {
      let resolve: () => void = () => undefined;
      moduleGate = new Promise((done) => { resolve = done; });
      return () => resolve();
    },
  };
}

async function importFresh(): Promise<typeof import('../audio-capture')> {
  return import(`../audio-capture?fresh=${Date.now()}-${Math.random()}`);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('canonical PCM spool', () => {
  it('spools clamped PCM16 batches and declares exactly what it spooled', async () => {
    const audio = installAudio();
    const mod = await importFresh();
    const rec = recorder();
    await mod.startRecording(rec.options);
    audio.emit(new Float32Array([-1.5, -1, 0]));
    audio.emit(new Float32Array([0.25, 1, 2]));

    expect(await mod.stopRecording()).toEqual({ chunkCount: 2, sampleCount: 6, opus: null });
    expect(rec.samples()).toEqual([-32768, -32768, 0, 8191, 32767, 32767]);
  });

  it('resamples a 48 kHz context to 16 kHz at the conversion boundary', async () => {
    const audio = installAudio(true, 48_000);
    const mod = await importFresh();
    const rec = recorder();
    await mod.startRecording(rec.options);
    audio.emit(new Float32Array(960).fill(0.5));
    audio.emit(new Float32Array(2).fill(0.5)); // too short to yield a 16 kHz sample yet

    expect(await mod.stopRecording()).toEqual({ chunkCount: 1, sampleCount: 320, opus: null });
    expect(rec.samples()).toEqual(Array(320).fill(16383));
  });
});

describe('release tail', () => {
  const speech = () => new Float32Array(320).fill(0.2);
  const quiet = () => new Float32Array(320).fill(0.001);

  /** `ms` of 16 kHz audio at a constant level. */
  const batch = (ms: number, level: number) => new Float32Array(ms * 16).fill(level);

  async function stopWithTail(maxTailMs: number) {
    const audio = installAudio();
    const mod = await importFresh();
    const rec = recorder();
    await mod.startRecording(rec.options);
    audio.emit(speech());
    let boundary: Awaited<ReturnType<typeof mod.stopRecording>> | undefined;
    const ending = mod.stopRecording(Date.now() + maxTailMs).then((value) => { boundary = value; return value; });
    ending.catch(() => undefined);
    /** Delivers one batch after release; returns whether stop has finished. */
    const feed = async (samples: Float32Array) => {
      audio.emit(samples);
      await settle();
      return boundary !== undefined;
    };
    return { audio, mod, rec, feed, ending };
  }

  it('keeps a final word that continues past release in the same contiguous spool, then ends on quiet', async () => {
    const word = batch(100, 0.2);
    const softer = batch(150, 0.03); // a quieter final syllable still counts as speech
    const pause = batch(100, 0.001);
    const rest = batch(60, 0.001);
    const { rec, feed, ending } = await stopWithTail(600);
    expect(await feed(word)).toBe(false);
    expect(await feed(softer)).toBe(false); // 250 ms in: past the base tail, still talking
    expect(await feed(pause)).toBe(false);
    expect(await feed(rest)).toBe(true); // 160 ms of quiet

    expect(await ending).toEqual({ chunkCount: 5, sampleCount: 320 + 410 * 16, opus: null });
    expect(rec.samples()).toEqual(pcm16(speech(), word, softer, pause, rest));
  });

  it('cancel during the tail discards it, and the next recording gets none of its samples', async () => {
    const { audio, mod, rec, ending } = await stopWithTail(600);
    const staleHandler = audio.nodes[0]?.port.onmessage;
    mod.cancelRecording();
    expect(await ending).toBeNull();
    expect(audio.stopTrack).toHaveBeenCalledTimes(1);

    const next = recorder();
    await mod.startRecording(next.options);
    staleHandler?.({ data: { type: 'audio', samples: speech() } });
    audio.emit(quiet());
    expect(await mod.stopRecording()).toEqual({ chunkCount: 1, sampleCount: 320, opus: null });
    expect(next.samples()).toEqual(pcm16(quiet()));
    expect(rec.chunks).toHaveLength(1);
  });
});

describe('bounded spool transport', () => {
  it('releases the microphone and reports once on disconnect, ignores old track events, and records again', async () => {
    const audio = installAudio();
    const mod = await importFresh();
    const failed = mock();
    const rec = recorder({ onFailure: failed });
    await mod.startRecording(rec.options);
    audio.emit(new Float32Array([0.2]));
    audio.disconnectMic();
    audio.disconnectMic();
    audio.emit(new Float32Array([0.8]));
    await settle();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('microphone disconnected') }));
    expect(audio.stopTrack).toHaveBeenCalledTimes(1);
    expect(audio.close).toHaveBeenCalledTimes(1);
    expect(rec.chunks).toHaveLength(1);

    await mod.startRecording(recorder({ onFailure: failed }).options);
    audio.emit(new Float32Array([0.4]));
    await expect(mod.stopRecording()).resolves.toEqual({ chunkCount: 1, sampleCount: 1, opus: null });
    audio.disconnectMic();
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it('reports disconnection while worklet startup is pending and never creates a late node', async () => {
    const audio = installAudio();
    const releaseModule = audio.holdModule();
    const mod = await importFresh();
    const failed = mock();
    const starting = mod.startRecording(recorder({ onFailure: failed }).options);
    await settle();
    audio.disconnectMic();
    await settle();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(audio.stopTrack).toHaveBeenCalledTimes(1);
    releaseModule();
    await starting;
    expect(audio.nodes).toHaveLength(0);
  });

  it('returns a worklet credit only once main confirms the write, and stop waits for that confirmation', async () => {
    const audio = installAudio();
    const mod = await importFresh();
    let confirm = () => undefined as void;
    await mod.startRecording({ onSpoolChunk: () => new Promise<void>((done) => { confirm = done; }) });
    audio.emit(new Float32Array([0.25]));
    await settle();
    expect(audio.credits()).toBe(0);

    const ending = mod.stopRecording();
    await settle();
    expect(audio.close).not.toHaveBeenCalled();
    confirm();
    expect(await ending).toEqual({ chunkCount: 1, sampleCount: 1, opus: null });
    expect(audio.credits()).toBe(1);
  });

  it.each([
    ['the worklet runs out of credits', (audio: ReturnType<typeof installAudio>) => audio.overflow()],
    ['main refuses a write', (audio: ReturnType<typeof installAudio>) => audio.emit(new Float32Array([0.25]))],
  ] as const)('fails capture and releases the microphone when %s, then records afresh', async (
    _reason: string,
    trigger: (audio: ReturnType<typeof installAudio>) => void,
  ) => {
    const audio = installAudio();
    const mod = await importFresh();
    const failed = mock();
    await mod.startRecording({
      onSpoolChunk: async () => { throw new Error('Main did not spool audio chunk 0.'); },
      onFailure: failed,
    });
    trigger(audio);
    await settle();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(audio.close).toHaveBeenCalledTimes(1);
    expect(audio.stopTrack).toHaveBeenCalledTimes(1);

    const rec = recorder();
    await mod.startRecording(rec.options);
    audio.emit(new Float32Array([0.5]));
    expect(await mod.stopRecording()).toEqual({ chunkCount: 1, sampleCount: 1, opus: null });
  });
});

describe('recording lifecycle', () => {
  it('resumes a suspended audio context before declaring capture started', async () => {
    const audio = installAudio();
    audio.suspendContext();
    const mod = await importFresh();
    await mod.startRecording(recorder().options);
    expect(audio.resume).toHaveBeenCalledTimes(1);
    audio.emit(new Float32Array([0.25]));
    expect(await mod.stopRecording()).toEqual({ chunkCount: 1, sampleCount: 1, opus: null });
    expect(audio.closePort).toHaveBeenCalledTimes(1);
  });

  it('rejects a draining capture if its processor crashes before acknowledging stop', async () => {
    const audio = installAudio(false);
    const mod = await importFresh();
    const failed = mock();
    await mod.startRecording(recorder({ onFailure: failed }).options);
    const ending = mod.stopRecording();
    await Promise.resolve();
    audio.nodes[0].onprocessorerror?.(new Event('processorerror'));
    await expect(ending).rejects.toThrow('audio processor failed');
    expect(failed).toHaveBeenCalledTimes(1);
    expect(audio.closePort).toHaveBeenCalledTimes(1);
  });

  it('fails capture and releases the microphone when the worklet never confirms its final boundary', async () => {
    const audio = installAudio(false);
    const mod = await importFresh();
    await mod.startRecording(recorder().options);
    audio.emit(new Float32Array([0.25]));
    await expect(mod.stopRecording()).rejects.toThrow('did not acknowledge stopping');
    expect(audio.stopTrack).toHaveBeenCalledTimes(1);
    expect(audio.close).toHaveBeenCalledTimes(1);
  });

  it('cancels audio that has already detached for draining without declaring a boundary', async () => {
    const audio = installAudio();
    const mod = await importFresh();
    const onPcmChunk = mock();
    const rec = recorder({ streaming: { recordingSessionId: 'cancel-drain', maxInFlightChunks: 50,
      onPcmChunk, onRealtimeDisabled: mock() } });
    await mod.startRecording(rec.options);
    audio.queued.push(new Float32Array([0.25]));
    const ending = mod.stopRecording();
    mod.cancelRecording();
    expect(await ending).toBeNull();
    expect(onPcmChunk).not.toHaveBeenCalled();
    expect(rec.chunks).toHaveLength(0);
    expect(audio.stopTrack).toHaveBeenCalledTimes(1);
  });

  it('records from the default mic when the chosen one is gone', async () => {
    const audio = installAudio();
    const mod = await importFresh();
    // What Chromium throws for an exact device ID it does not know.
    audio.getUserMedia.mockImplementationOnce(async () => {
      throw Object.assign(new Error(''), { name: 'OverconstrainedError', constraint: 'deviceId' });
    });
    mod.setSelectedDeviceId('unplugged-mic');
    const rec = recorder();
    await mod.startRecording(rec.options);
    const speech = new Float32Array(320).fill(0.2);
    audio.emit(speech);
    await mod.stopRecording();

    expect(audio.getUserMedia).toHaveBeenLastCalledWith({ audio: expect.not.objectContaining({ deviceId: expect.anything() }) as MediaTrackConstraints });
    expect(rec.samples()).toEqual(pcm16(speech));
  });

  it('drains audio queued in the worklet before stop into the spool and final realtime frame exactly once', async () => {
    const audio = installAudio();
    const mod = await importFresh();
    const chunks: Array<[number, number]> = [];
    const head = new Float32Array(640).fill(0.25);
    const tail = new Float32Array(100).fill(-0.5);

    mod.setSelectedDeviceId('mic-123');
    const rec = recorder({ streaming: {
      recordingSessionId: 'capture-session',
      maxInFlightChunks: 50,
      onPcmChunk: (chunk) => chunks.push([chunk.sequence, chunk.pcm.byteLength]),
      onRealtimeDisabled: mock(),
    } });
    await mod.startRecording(rec.options);
    audio.emit(head);
    audio.queued.push(tail);
    const boundary = await mod.stopRecording();

    expect(audio.getUserMedia).toHaveBeenCalledWith({
      audio: expect.objectContaining({ deviceId: { exact: 'mic-123' } }) as MediaTrackConstraints,
    });
    expect(chunks).toEqual([[0, 640], [1, 640], [2, 200]]);
    expect(boundary).toEqual({ chunkCount: 2, sampleCount: 740, opus: null });
    expect(rec.samples()).toEqual(pcm16(head, tail));
    expect(audio.stopTrack).toHaveBeenCalledTimes(1);
    expect(audio.disconnect).toHaveBeenCalledTimes(2);
    expect(audio.close).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['microphone permission', 'holdMic'],
    ['worklet module load', 'holdModule'],
  ] as const)('cancel during pending %s never starts capture and releases its resources', async (_reason: string, hold: 'holdMic' | 'holdModule') => {
    const audio = installAudio();
    const mod = await importFresh();
    const release = audio[hold]();
    const onPcmChunk = mock();

    const starting = mod.startRecording(recorder({
      streaming: { recordingSessionId: 'stale', maxInFlightChunks: 50, onPcmChunk, onRealtimeDisabled: mock() },
    }).options);
    mod.cancelRecording();
    release();
    await starting;
    await settle();

    expect(audio.nodes).toHaveLength(0);
    expect(audio.stopTrack).toHaveBeenCalledTimes(1);
    expect(audio.close).toHaveBeenCalledTimes(1);
    expect(onPcmChunk).not.toHaveBeenCalled();

    // The next recording is not blocked by the cancelled one.
    await mod.startRecording(recorder().options);
    expect(audio.nodes).toHaveLength(1);
    audio.emit(new Float32Array([0.25]));
    expect(await mod.stopRecording()).toEqual({ chunkCount: 1, sampleCount: 1, opus: null });
  });
});

describe('warm audio stream', () => {
  describe('opted in', () => {
    /** 450 ms at 16 kHz: what the ring hands the next recording. */
    const PRE_ROLL = 7200;
    const idle = () => Float32Array.from({ length: 16_000 }, (_, index) => (index % 100) / 1000);
    // The cue allowance reads performance.now(); without this the pre-roll depends on process uptime.
    let uptime: ReturnType<typeof spyOn>;
    beforeEach(() => { uptime = spyOn(performance, 'now').mockReturnValue(60_000); });
    afterEach(() => uptime.mockRestore());

    async function parked() {
      const audio = installAudio();
      const mod = await importFresh();
      mod.setWarmMicrophone(true);
      await settle();
      return { audio, mod };
    }

    it('heads the next recording with the last 450 ms before the press, on the mic it kept open', async () => {
      const { audio, mod } = await parked();
      expect(audio.getUserMedia).toHaveBeenCalledTimes(1);
      const heard = idle();
      audio.hearWhileIdle(heard);
      const rec = recorder({ pressedAt: Date.now() });
      expect((await mod.startRecording(rec.options)).preRollSamples).toBe(PRE_ROLL);
      const speech = new Float32Array(320).fill(0.2);
      audio.emit(speech);

      expect(await mod.stopRecording()).toEqual({ chunkCount: 2, sampleCount: PRE_ROLL + 320, opus: null });
      expect(rec.samples()).toEqual(pcm16(heard.slice(-PRE_ROLL), speech));
      // Parked again, not reopened.
      expect(audio.stopTrack).not.toHaveBeenCalled();
      // Agent Mode takes the warm mic but none of its pre-roll.
      audio.hearWhileIdle(idle());
      expect((await mod.startRecording(recorder().options)).preRollSamples).toBe(0);
      expect(await mod.stopRecording()).toEqual({ chunkCount: 0, sampleCount: 0, opus: null });
      expect(audio.getUserMedia).toHaveBeenCalledTimes(1);

      mod.setWarmMicrophone(false);
      await settle();
      expect(audio.stopTrack).toHaveBeenCalledTimes(1);
      expect(audio.close).toHaveBeenCalledTimes(1);
    });

    it('keeps a soft final word after release even when the pre-roll was loud', async () => {
      const { audio, mod } = await parked();
      audio.hearWhileIdle(new Float32Array(16_000).fill(0.9)); // media playing before the press
      await mod.startRecording(recorder({ pressedAt: Date.now() }).options);
      audio.emit(new Float32Array(320).fill(0.2));
      let done = false;
      const ending = mod.stopRecording(Date.now() + 60_000).then((boundary) => { done = true; return boundary; });
      await settle(); // the release-tail listener is now hearing
      audio.emit(new Float32Array(250 * 16).fill(0.03)); // 250 ms of a softer syllable
      await settle();
      expect(done).toBe(false);
      audio.emit(new Float32Array(250 * 16).fill(0.001));
      expect(await ending).toEqual({ chunkCount: 4, sampleCount: PRE_ROLL + 320 + 500 * 16, opus: null });
      mod.setWarmMicrophone(false);
    });

    it('closes the mic on cancel so the dropped utterance never becomes pre-roll', async () => {
      const { audio, mod } = await parked();
      await mod.startRecording(recorder().options);
      audio.emit(new Float32Array(320).fill(0.2));
      mod.cancelRecording();
      await settle();
      expect(audio.stopTrack).toHaveBeenCalledTimes(1);
      expect(audio.close).toHaveBeenCalledTimes(1);
      // A fresh mic, with a fresh ring, is kept ready instead.
      expect(audio.getUserMedia).toHaveBeenCalledTimes(2);
    });

    it('reopens on the new device when the system default changes', async () => {
      const { audio, mod } = await parked();
      audio.changeDevices('mic-b');
      await settle();
      expect(audio.stopTrack).toHaveBeenCalledTimes(1);
      expect(audio.getUserMedia).toHaveBeenCalledTimes(2);
      expect(audio.tracks.at(-1)?.label).toBe('Default - mic-b');
      mod.setWarmMicrophone(false);
    });

    it('finishes a recording on the old mic when a new one is chosen, then keeps the new one ready', async () => {
      const { audio, mod } = await parked();
      await mod.startRecording(recorder().options);
      await mod.recreateStream('mic-2');
      // Nothing opens the new mic while the take is still recording.
      expect(audio.getUserMedia).toHaveBeenCalledTimes(1);
      expect(audio.tracks[0]?.readyState).toBe('live');
      await mod.stopRecording();
      await settle();
      expect(audio.tracks[0]?.readyState).toBe('ended');
      expect(audio.getUserMedia).toHaveBeenLastCalledWith({
        audio: expect.objectContaining({ deviceId: { exact: 'mic-2' } }) as MediaTrackConstraints,
      });
      expect(audio.tracks.at(-1)?.readyState).toBe('live');
      mod.setWarmMicrophone(false);
    });

    it('releases a parked mic that disconnects and does not reopen it until the next recording', async () => {
      const { audio, mod } = await parked();
      audio.disconnectMic();
      expect(audio.close).toHaveBeenCalledTimes(1);
      // Nor when the device list then changes, as it does for an unplug.
      audio.changeDevices('mic-a');
      await settle();
      expect(audio.getUserMedia).toHaveBeenCalledTimes(1);

      expect((await mod.startRecording(recorder().options)).preRollSamples).toBe(0);
      expect(audio.getUserMedia).toHaveBeenCalledTimes(2);
      mod.setWarmMicrophone(false);
      await mod.stopRecording();
      expect(audio.close).toHaveBeenCalledTimes(2);
    });
  });
});
