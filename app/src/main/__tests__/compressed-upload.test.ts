import { afterAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { DEFAULT_MANAGED_LOCAL } from '../../shared/managed-local-selection';
import type { AppConfig, TranscriptionProviderId } from '../../types/ipc';
import { installElectronMock, resetElectronMock } from '../../test/electron-mock';
import { buildOpusWebm, OpusPacketCollector } from '../webm-opus';
import type { RecognitionSettings } from '../transcription';
import { OPUS_FRAME_HEADER_BYTES } from '../../shared/opus-upload';

const vi = { fn: mock };

installElectronMock();
mock.module('electron-store', () => ({ default: class {
  get() { return undefined; }
  set() {}
} }));

afterAll(() => {
  mock.restore();
});

const RECOGNITION: RecognitionSettings = { language: 'auto', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false };
// Stand-ins: the providers upload these bytes unchanged, so only their media type and content matter here.
const WAV = Uint8Array.of(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4);
const WEBM = Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3, 9, 8, 7, 6);

function config(activeProvider: AppConfig['transcription']['activeProvider']): AppConfig {
  return {
    managedLocal: structuredClone(DEFAULT_MANAGED_LOCAL),
    whisperUrl: 'http://localhost:8080/inference',
    transcription: {
      activeProvider,
      providers: {
        localWhisperCpp: { endpoint: 'http://localhost:8080/inference' },
        openai: { baseUrl: 'https://api.openai.com/v1', model: 'whisper-1' },
        sarvam: { model: 'saaras:v4', mode: 'transcribe' },
        azureSpeech: { endpoint: '', region: '' },
        googleCloudSpeech: { project: '', location: 'global', model: '', credentialSource: 'service-account' },
        nvidiaSpeechNim: { endpoint: '', model: '', auth: 'none', headerName: '', supportsAutomaticLanguageDetection: false, supportsTranslation: false, supportsDictionaryHints: false },
        customOpenAiCompatible: { endpoint: 'http://localhost:8000/v1/audio/transcriptions', model: 'whisper-1', auth: 'none', headerName: '' },
        whisperLiveKit: { baseUrl: 'http://localhost:8000', auth: 'none' },
      },
    },
    selectedDeviceId: null,
    removeFillerWords: true,
    language: 'auto',
    task: 'transcribe', script: 'native',
    dictionary: [],
    pasteStrategy: { default: 'ctrl-v', overrides: {} },
    recordingSounds: true,
    warmMicrophone: false,
    dictationHistoryDays: 30,
    setupChecklistDismissed: false,
    onboarding: { status: 'complete' },
    shortcuts: {
      dictation: { binding: { keyCode: null, modifiers: ['ctrl', 'win'] }, activationMode: 'push-to-talk' },
      agent: { binding: { keyCode: null, modifiers: ['alt', 'win'] }, activationMode: 'push-to-talk' },
    },
    dictation: { mode: 'batch', formatter: null },
    agent: {
      enabled: false,
      provider: { baseUrl: '', model: '', apiKeyEnvVar: '', thinkingEnabled: true },
      mcpServers: [],
    },
  };
}

const vault = { read: (id: string) => (id === 'openai-api-key' ? 'sk-test-key-12345' : null) };
const sarvamResponse = (transcript: string) => ({ ok: true, json: async () => ({ transcript }) } as Response);
const sarvamKey = { read: (id: string) => (id === 'sarvam-api-key' ? 'sarvam-test-key' : null) };
const okResponse = (text: string) => ({ ok: true, json: async () => ({ text }) } as Response);

/** The file part the provider uploaded: its media type and bytes. */
async function uploadedFile(call: unknown[]) {
  const init = call[1] as { body: FormData };
  const file = init.body.get('file') as File;
  return { type: file.type, bytes: new Uint8Array(await file.arrayBuffer()) };
}

function packetFrame(index: number, bytes: number[]): ArrayBuffer {
  const frame = new Uint8Array(OPUS_FRAME_HEADER_BYTES + bytes.length);
  const view = new DataView(frame.buffer);
  view.setUint32(0, index, true);
  view.setUint16(4, bytes.length, true);
  frame.set(bytes, OPUS_FRAME_HEADER_BYTES);
  return frame.buffer;
}

describe('compressed recording uploads', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetElectronMock();
    fetchMock = vi.fn() as ReturnType<typeof vi.fn>;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  it('uploads a recording with compressed audio to OpenAI as WebM', async () => {
    const { getTranscriber } = await import('../providers');
    const { transcribeRecording } = await import('../transcription');
    fetchMock.mockResolvedValue(okResponse('from openai'));

    const text = await transcribeRecording(getTranscriber(config('openai'), vault), {
      audio: WAV, compressedAudio: WEBM, recognition: RECOGNITION,
    });

    expect(text).toBe('from openai');
    expect(await uploadedFile(fetchMock.mock.calls[0]!)).toEqual({ type: 'audio/webm', bytes: WEBM });
  });

  it('keeps a self-hosted endpoint on the identical WAV, even when compressed audio exists', async () => {
    const { getTranscriber } = await import('../providers');
    const { transcribeRecording } = await import('../transcription');
    fetchMock.mockResolvedValue(okResponse('from self-hosted'));

    await transcribeRecording(getTranscriber(config('custom-open-ai-compatible'), vault), {
      audio: WAV, compressedAudio: WEBM, recognition: RECOGNITION,
    });

    expect(await uploadedFile(fetchMock.mock.calls[0]!)).toEqual({ type: 'audio/wav', bytes: WAV });
  });

  it('a request that fails as WAV too does not switch the provider off compressed uploads', async () => {
    const { getTranscriber } = await import('../providers');
    const { transcribeRecording } = await import('../transcription');
    const transcribe = () => transcribeRecording(getTranscriber(config('openai'), vault), {
      audio: WAV, compressedAudio: WEBM, recognition: RECOGNITION,
    });
    fetchMock.mockResolvedValue({ ok: false, status: 400 } as Response);
    await expect(transcribe()).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockResolvedValue(okResponse('model fixed'));
    expect(await transcribe()).toBe('model fixed');
    expect((await uploadedFile(fetchMock.mock.calls[2]!)).type).toBe('audio/webm');
  });

  it('retries a refused compressed upload once as WAV, then never sends that provider compressed audio again', async () => {
    const { getTranscriber } = await import('../providers');
    const { transcribeRecording } = await import('../transcription');
    // The refusal is remembered for the whole process, so it goes to an id no other test file uses.
    const transcriber = { ...getTranscriber(config('openai'), vault), id: 'refuses-webm' as TranscriptionProviderId };
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 415 } as Response)
      .mockResolvedValue(okResponse('wav fallback'));

    expect(await transcribeRecording(transcriber, {
      audio: WAV, compressedAudio: WEBM, recognition: RECOGNITION,
    })).toBe('wav fallback');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((await uploadedFile(fetchMock.mock.calls[1]!)).type).toBe('audio/wav');

    expect(await transcribeRecording(transcriber, {
      audio: WAV, compressedAudio: WEBM, recognition: RECOGNITION,
    })).toBe('wav fallback');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect((await uploadedFile(fetchMock.mock.calls[2]!)).type).toBe('audio/wav');
  });

  it('a near-silent clip recognized only as WAV does not switch the provider off compressed uploads', async () => {
    const { getTranscriber } = await import('../providers');
    const { transcribeRecording } = await import('../transcription');
    const transcribe = () => transcribeRecording(getTranscriber(config('sarvam'), sarvamKey), {
      audio: WAV, compressedAudio: WEBM, recognition: RECOGNITION, nearSilent: true,
    });
    fetchMock.mockResolvedValueOnce(sarvamResponse('')).mockResolvedValue(sarvamResponse('quiet words'));
    expect(await transcribe()).toBe('quiet words');
    await transcribe();
    expect((await uploadedFile(fetchMock.mock.calls[2]!)).type).toBe('audio/webm');
  });

  it('retries a clip once as WAV when WebM comes back empty, then sends that provider WAV', async () => {
    const { getTranscriber } = await import('../providers');
    const { transcribeRecording } = await import('../transcription');
    const transcriber = { ...getTranscriber(config('sarvam'), sarvamKey), id: 'empty-webm' as TranscriptionProviderId };
    fetchMock.mockResolvedValueOnce(sarvamResponse('')).mockResolvedValue(sarvamResponse('spoken words'));
    expect(await transcribeRecording(transcriber, {
      audio: WAV, compressedAudio: WEBM, recognition: RECOGNITION,
    })).toBe('spoken words');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((await uploadedFile(fetchMock.mock.calls[1]!)).type).toBe('audio/wav');

    fetchMock.mockClear();
    fetchMock.mockResolvedValue(sarvamResponse('next'));
    expect(await transcribeRecording(transcriber, {
      audio: WAV, compressedAudio: WEBM, recognition: RECOGNITION,
    })).toBe('next');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await uploadedFile(fetchMock.mock.calls[0]!)).type).toBe('audio/wav');
  });
});

describe('compressed upload fallbacks', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetElectronMock();
    fetchMock = vi.fn() as ReturnType<typeof vi.fn>;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  it('a WebM answered without a transcript field, as Google answers when it recognized nothing, is retried as WAV', async () => {
    const { getTranscriber } = await import('../providers');
    const { transcribeRecording } = await import('../transcription');
    const transcriber = { ...getTranscriber(config('openai'), vault), id: 'no-transcript-field' as TranscriptionProviderId };
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ metadata: {} }) } as Response).mockResolvedValue(okResponse('spoken words'));

    expect(await transcribeRecording(transcriber, { audio: WAV, compressedAudio: WEBM, recognition: RECOGNITION })).toBe('spoken words');
    expect((await uploadedFile(fetchMock.mock.calls[1]!)).type).toBe('audio/wav');
  });

  it('an unreadable answer to a clip that is empty as WAV too does not switch the provider off compressed uploads', async () => {
    const { getTranscriber } = await import('../providers');
    const { transcribeRecording, acceptsCompressedUpload } = await import('../transcription');
    const transcriber = { ...getTranscriber(config('openai'), vault), id: 'nothing-spoken' as TranscriptionProviderId };
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ metadata: {} }) } as Response).mockResolvedValue(okResponse(''));

    expect(await transcribeRecording(transcriber, { audio: WAV, compressedAudio: WEBM, recognition: RECOGNITION })).toBe('');
    expect(acceptsCompressedUpload(transcriber)).toBe(true);
  });

  it('an Azure endpoint that is not Microsoft\'s gets the WAV it always got', async () => {
    const { getTranscriber } = await import('../providers');
    const { acceptsCompressedUpload } = await import('../transcription');
    const azure = (endpoint: string, region: string) => {
      const settings = config('azure-speech');
      settings.transcription.providers.azureSpeech = { endpoint, region };
      return acceptsCompressedUpload(getTranscriber(settings, vault));
    };
    expect(azure('https://speech.my-company.net', '')).toBe(false);
    expect(azure('https://cognitiveservices.azure.com.my-company.net', '')).toBe(false);
    expect(azure('https://my-resource.cognitiveservices.azure.com', '')).toBe(true);
    expect(azure('', 'eastus')).toBe(true);
  });
});

describe('Opus packet collection', () => {
  it('hands over the packets in order once they all arrive', () => {
    const collector = new OpusPacketCollector();
    collector.append({ head: new ArrayBuffer(19), frames: packetFrame(0, [1, 2]) });
    collector.append({ head: null, frames: packetFrame(1, [3]) });

    const capture = collector.take();
    expect(capture?.packetCount).toBe(2);
    expect([...capture!.packet(0)]).toEqual([1, 2]);
    expect([...capture!.packet(1)]).toEqual([3]);
  });

  it('drops the whole compressed path on a gap, so only the WAV is uploaded', () => {
    const collector = new OpusPacketCollector();
    collector.append({ head: new ArrayBuffer(19), frames: packetFrame(0, [1, 2]) });
    collector.append({ head: null, frames: packetFrame(2, [3, 4]) });

    expect(collector.take()).toBeNull();
  });

  it('a cancelled recording leaves nothing behind, and the next one is compressed even if it was broken', () => {
    const collector = new OpusPacketCollector();
    collector.append({ head: new ArrayBuffer(19), frames: packetFrame(1, [1, 2]) });
    collector.clear();
    expect(collector.take()).toBeNull();

    collector.append({ head: new ArrayBuffer(19), frames: packetFrame(1, [1, 2]) });
    collector.clear();
    collector.append({ head: new ArrayBuffer(19), frames: packetFrame(0, [5]) });
    expect([...collector.take()!.packet(0)]).toEqual([5]);
  });
});

/** The payloads of every element with one of `ids`, searching inside the containers that hold audio. */
function elements(bytes: Uint8Array, ids: number[]): Uint8Array[] {
  const containers = [0x18538067, 0x1654ae6b, 0xae, 0x1f43b675, 0xa0];
  const found: Uint8Array[] = [];
  const read = (at: number, keepMarker: boolean): [value: number, next: number] => {
    const length = Math.clz32(bytes[at]!) - 23;
    let value = keepMarker ? bytes[at]! : bytes[at]! & (0xff >> length);
    for (let i = 1; i < length; i += 1) value = value * 256 + bytes[at + i]!;
    return [value, at + length];
  };
  for (let at = 0; at < bytes.length;) {
    const [id, sizeAt] = read(at, true);
    const [size, start] = read(sizeAt, false);
    const payload = bytes.subarray(start, start + size);
    if (ids.includes(id)) found.push(payload);
    if (containers.includes(id)) found.push(...elements(payload, ids));
    at = start + size;
  }
  return found;
}

describe('trimmed compressed recordings', () => {
  it('are built when the recording ends late in a 20 ms frame, where Chromium flushes one packet more', () => {
    const head = new Uint8Array(19);
    head.set(new TextEncoder().encode('OpusHead'));
    head.set([1, 1, 104], 8);
    // Chromium's encoder produced 374 packets for this length: 371 whole frames, 240 samples and the flush pad.
    const samples = 371 * 320 + 240;
    const webm = buildOpusWebm({ head, packetCount: 374, packet: (index) => Uint8Array.of(index % 256), zero() {} }, samples, 0, samples);
    // Packets 0 to 372 reach the last sample once the 312-sample preskip is dropped; the extra one is left out.
    expect(elements(webm, [0xa3, 0xa1])).toHaveLength(373);
    const [discard] = elements(webm, [0x75a2]);
    expect(Number(new DataView(discard!.buffer, discard!.byteOffset).getBigInt64(0))).toBe(Math.round((373 * 960 - 312 - samples * 3) * 1e9 / 48_000));
  });

  it('carry exactly the kept speech, starting at most 20 ms early and ending on its last sample', () => {
    const head = new Uint8Array(19);
    head.set(new TextEncoder().encode('OpusHead'));
    // Version 1, mono, and Chromium's preskip of 104 samples at 16 kHz.
    head.set([1, 1, 104], 8);
    // One second and its flush pad; each packet holds its own number.
    const webm = buildOpusWebm({ head, packetCount: 51, packet: (index) => Uint8Array.of(index), zero() {} }, 16_000, 700, 15_000);

    // Kept: samples 700 to 15,700. Packet 2 starts at 640, 3.75 ms early; packet 49 reaches past the end.
    // SimpleBlock and Block: track, two timecode bytes, flags, then the packet.
    expect(elements(webm, [0xa3, 0xa1]).map((block) => block[4])).toEqual(Array.from({ length: 48 }, (_, i) => i + 2));
    // The decoder drops 312 samples at 48 kHz (104 at 16 kHz) from the front...
    const [codecPrivate] = elements(webm, [0x63a2]);
    expect(codecPrivate![10]! + codecPrivate![11]! * 256).toBe(312);
    // ...and 588 from the end: 48 packets * 960 - 312 - 588 = 45,180, which is samples 640 to 15,700.
    const [discard] = elements(webm, [0x75a2]);
    expect(new DataView(discard!.buffer, discard!.byteOffset).getBigInt64(0)).toBe(12_250_000n);
  });
});
