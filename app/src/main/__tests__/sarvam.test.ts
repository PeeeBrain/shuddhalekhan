import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import type { TranscriptionRequest } from '../transcription';
import { createSarvamTranscriber } from '../sarvam';
import { DEFAULT_SARVAM_CONFIG } from '@shuddhalekhan/shared/sarvam';

const recognition = { language: 'hi', task: 'transcribe', script: 'native', dictionary: ['PhonePe'], removeFillerWords: false } as const;
const request = (): TranscriptionRequest => ({ audio: new Uint8Array([1, 2, 3]), recognition: { ...recognition, dictionary: [...recognition.dictionary] } });

describe('Sarvam transcription', () => {
  afterEach(() => { fetchSpy?.mockRestore(); });
  let fetchSpy: ReturnType<typeof spyOn>;

  it('uploads WAV with subscription authentication, BCP-47 language, model, mode, and JSON keyterms', async () => {
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ transcript: '  नमस्ते PhonePe  ' }));
    const transcriber = createSarvamTranscriber(DEFAULT_SARVAM_CONFIG, 'secret');
    const input = request();
    expect(await transcriber.transcribe({ ...input, recognition: { ...input.recognition, script: 'codemix' } })).toBe('नमस्ते PhonePe');
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('https://api.sarvam.ai/speech-to-text');
    const init = fetchSpy.mock.calls[0]?.[1];
    expect(init?.headers).toEqual({ 'api-subscription-key': 'secret' });
    const body = init?.body;
    expect(body).toBeInstanceOf(FormData);
    if (!(body instanceof FormData)) throw new Error('Expected multipart upload');
    expect(body.get('model')).toBe('saaras:v4');
    expect(body.get('mode')).toBe('codemix');
    expect(body.get('language_code')).toBe('hi-IN');
    expect(body.get('keyterms')).toBe('["PhonePe"]');
    const file = body.get('file');
    if (!(file instanceof Blob)) throw new Error('Expected WAV file');
    expect(await file.arrayBuffer()).toEqual(request().audio.buffer);
    expect(transcriber.capabilities.maxDurationSeconds).toBe(30);
  });
});
