import { afterAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { DEFAULT_MANAGED_LOCAL } from '../../shared/managed-local-selection';
import type { AppConfig } from '../../types/ipc';
import { installElectronMock, resetElectronMock } from '../../test/electron-mock';
import { OpusPacketCollector } from '../webm-opus';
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
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 415 } as Response)
      .mockResolvedValue(okResponse('wav fallback'));

    expect(await transcribeRecording(getTranscriber(config('openai'), vault), {
      audio: WAV, compressedAudio: WEBM, recognition: RECOGNITION,
    })).toBe('wav fallback');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((await uploadedFile(fetchMock.mock.calls[1]!)).type).toBe('audio/wav');

    expect(await transcribeRecording(getTranscriber(config('openai'), vault), {
      audio: WAV, compressedAudio: WEBM, recognition: RECOGNITION,
    })).toBe('wav fallback');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect((await uploadedFile(fetchMock.mock.calls[2]!)).type).toBe('audio/wav');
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
