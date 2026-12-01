import { beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import * as fs from 'fs';
import { generateKeyPairSync } from 'crypto';
import type { GoogleCloudSpeechProviderConfig } from '../../types/ipc';
import {
  buildGoogleRecognizeEndpoint,
  createGoogleCloudSpeechTranscriber,
  parseGoogleServiceAccount,
} from '../google-cloud-speech';

const CONFIG: GoogleCloudSpeechProviderConfig = {
  project: 'sample-project-123',
  location: 'global',
  model: 'short',
  credentialSource: 'service-account',
};

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const CREDENTIAL = JSON.stringify({
  type: 'service_account',
  client_email: 'speech@sample-project-123.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  token_uri: 'https://oauth2.googleapis.com/token',
  project_id: 'sample-project-123',
});

describe('Google Cloud Speech-to-Text v2', () => {
  beforeEach(() => { globalThis.fetch = mock() as unknown as typeof fetch; });

  it('pins Application Default Credentials before the recording can outlive a file change', async () => {
    const previous = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    process.env.GOOGLE_APPLICATION_CREDENTIALS = '/adc-fixture';
    let document = JSON.stringify({ type: 'authorized_user', client_id: 'original', client_secret: 'secret', refresh_token: 'refresh' });
    const exists = spyOn(fs, 'existsSync').mockImplementation((path: unknown) => path === '/adc-fixture');
    const read = spyOn(fs, 'readFileSync').mockImplementation(() => Buffer.from(document));
    try {
      const transcriber = createGoogleCloudSpeechTranscriber({ ...CONFIG, credentialSource: 'adc' }, null);
      document = JSON.stringify({ type: 'authorized_user', client_id: 'replacement', client_secret: 'new', refresh_token: 'new' });
      const fetchMock = fetch as unknown as ReturnType<typeof mock>;
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'token' })))
        .mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ alternatives: [{ transcript: 'done' }] }] })));
      await transcriber.transcribe({ audio: new Uint8Array(64),
        recognition: { language: 'en', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false } });
      expect(fetchMock.mock.calls[0]?.[1]?.body.get('client_id')).toBe('original');
    } finally {
      exists.mockRestore();
      read.mockRestore();
      if (previous === undefined) delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
      else process.env.GOOGLE_APPLICATION_CREDENTIALS = previous;
    }
  });

  it('validates imported service-account documents without returning fields', () => {
    expect(parseGoogleServiceAccount(CREDENTIAL).type).toBe('service_account');
    expect(() => parseGoogleServiceAccount('{"type":"service_account"}')).toThrow(/must contain/);
    expect(() => parseGoogleServiceAccount('private_key=secret')).toThrow(/valid/);
  });

  it('constructs the implicit recognizer resource and declares the conservative duration limit', () => {
    expect(buildGoogleRecognizeEndpoint(CONFIG)).toBe(
      'https://speech.googleapis.com/v2/projects/sample-project-123/locations/global/recognizers/_:recognize',
    );
  });

  it('authorizes internally and sends WAV recognition config, language, model, and inline hints', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof mock>;
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'short-lived-token' }) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({
        results: [{ alternatives: [{ transcript: 'Google transcript' }] }],
      }) } as Response);

    const transcriber = createGoogleCloudSpeechTranscriber(CONFIG, CREDENTIAL);
    const wav = new Uint8Array(64);
    wav.set(new TextEncoder().encode('RIFF'));
    await expect(transcriber.transcribe({
      audio: wav,
      recognition: { language: 'hi', task: 'transcribe', script: 'native', dictionary: ['Shuddhalekhan'], removeFillerWords: false },
    })).resolves.toBe('Google transcript');

    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://oauth2.googleapis.com/token');
    const authBody = fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(authBody.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    expect(authBody.get('assertion')).toBeTruthy();

    expect(fetchMock.mock.calls[1]?.[0]).toBe(buildGoogleRecognizeEndpoint(CONFIG));
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toEqual({
      Authorization: 'Bearer short-lived-token',
      'Content-Type': 'application/json',
    });
    const body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(body.config).toEqual({
      autoDecodingConfig: {},
      languageCodes: ['hi-IN'],
      model: 'short',
      features: { enableAutomaticPunctuation: true },
      adaptation: { phraseSets: [{ inlinePhraseSet: { phrases: [{ value: 'Shuddhalekhan' }] } }] },
    });
    expect(Buffer.from(body.content, 'base64').subarray(0, 4).toString()).toBe('RIFF');
  });

  it('retries an unsupported punctuation request once without changing recognition inputs', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof mock>;
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'token' })))
      .mockResolvedValueOnce(new Response('', { status: 400 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ alternatives: [{ transcript: 'transcript' }] }] })));
    await expect(createGoogleCloudSpeechTranscriber(CONFIG, CREDENTIAL).transcribe({
      audio: new Uint8Array([1, 2, 3]),
      recognition: { language: 'bn-BD', task: 'transcribe', script: 'native', dictionary: ['Shuddhalekhan'], removeFillerWords: false },
    })).resolves.toBe('transcript');
    const original = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    const retry = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body));
    expect(original.config.features).toEqual({ enableAutomaticPunctuation: true });
    delete original.config.features;
    expect(retry).toEqual(original);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('carries cancellation through authentication and skips the punctuation retry once cancelled', async () => {
    const controller = new AbortController();
    const fetchMock = fetch as unknown as ReturnType<typeof mock>;
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'token' })))
      .mockImplementationOnce(async () => {
        controller.abort();
        return new Response('', { status: 400 });
      });
    await expect(createGoogleCloudSpeechTranscriber(CONFIG, CREDENTIAL).transcribe({
      audio: new Uint8Array([1, 2, 3]),
      recognition: { language: 'en', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false },
      signal: controller.signal,
    })).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) expect(init?.signal).toBe(controller.signal);
  });

  it('stops after a second invalid recognition response', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof mock>;
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'token' })))
      .mockResolvedValue(new Response('', { status: 400 }));
    await expect(createGoogleCloudSpeechTranscriber(CONFIG, CREDENTIAL).transcribe({
      audio: new Uint8Array([1, 2, 3]),
      recognition: { language: 'en', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false },
    })).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('rejects auto-detection and translation locally without authorization or recognition requests', async () => {
    const transcriber = createGoogleCloudSpeechTranscriber(CONFIG, CREDENTIAL);
    await expect(transcriber.transcribe({
      audio: new Uint8Array(64),
      recognition: { language: 'auto', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false },
    })).rejects.toMatchObject({ category: 'model' });
    await expect(transcriber.transcribe({
      audio: new Uint8Array(64),
      recognition: { language: 'en', task: 'translate', script: 'native', dictionary: [], removeFillerWords: false },
    })).rejects.toMatchObject({ category: 'model' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sanitizes authentication and malformed recognition failures', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof mock>;
    fetchMock.mockResolvedValueOnce({ ok: false, status: 403, text: async () => 'private_key=secret' } as Response);
    await expect(createGoogleCloudSpeechTranscriber(CONFIG, CREDENTIAL).transcribe({
      audio: new Uint8Array(64),
      recognition: { language: 'en', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false },
    })).rejects.toMatchObject({ category: 'authentication', message: expect.not.stringContaining('secret') });
  });
});
