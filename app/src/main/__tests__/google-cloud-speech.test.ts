import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import * as fs from 'fs';
import { generateKeyPairSync } from 'crypto';
import type { GoogleCloudSpeechProviderConfig } from '../../types/ipc';
import {
  buildGoogleRecognizeEndpoint,
  createGoogleCloudSpeechTranscriber,
  parseGoogleServiceAccount,
} from '../google-cloud-speech';
import type { RecognitionSettings } from '../transcription';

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

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const RECOGNITION: RecognitionSettings = { language: 'en', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false };
const credentialFor = (clientEmail: string) => JSON.stringify({
  type: 'service_account',
  client_email: clientEmail,
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  token_uri: TOKEN_URL,
  project_id: 'sample-project-123',
});
const tokenRequests = (fetchMock: ReturnType<typeof mock>) => fetchMock.mock.calls.filter((call: unknown[]) => call[0] === TOKEN_URL).length;

describe('Google Cloud Speech-to-Text v2', () => {
  const realFetch = globalThis.fetch;
  beforeEach(() => { globalThis.fetch = mock() as unknown as typeof fetch; });
  afterEach(() => { globalThis.fetch = realFetch; });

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

  it('reuses the access token for a later dictation with the same credentials', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof mock>;
    fetchMock.mockImplementation(async (url: string) => url === TOKEN_URL
      ? Response.json({ access_token: 'reused-token', expires_in: 3600 })
      : Response.json({ results: [{ alternatives: [{ transcript: 'again' }] }] }));
    const transcriber = createGoogleCloudSpeechTranscriber(CONFIG, credentialFor('reuse@sample-project-123.iam.gserviceaccount.com'));
    await transcriber.transcribe({ audio: new Uint8Array([1]), recognition: RECOGNITION });
    await expect(transcriber.transcribe({ audio: new Uint8Array([2]), recognition: RECOGNITION })).resolves.toBe('again');
    expect(tokenRequests(fetchMock)).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('replaces a cached token that Google rejects, once, and still delivers the text', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof mock>;
    const transcriber = createGoogleCloudSpeechTranscriber(CONFIG, credentialFor('revoked@sample-project-123.iam.gserviceaccount.com'));
    fetchMock.mockResolvedValueOnce(Response.json({ access_token: 'revoked-token', expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ results: [{ alternatives: [{ transcript: 'first' }] }] }))
      .mockResolvedValueOnce(new Response('', { status: 401 }))
      .mockResolvedValueOnce(Response.json({ access_token: 'replacement-token', expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ results: [{ alternatives: [{ transcript: 'after rotation' }] }] }));
    await transcriber.transcribe({ audio: new Uint8Array([1]), recognition: RECOGNITION });
    await expect(transcriber.transcribe({ audio: new Uint8Array([2]), recognition: RECOGNITION })).resolves.toBe('after rotation');
    expect(tokenRequests(fetchMock)).toBe(2);
    expect(fetchMock.mock.calls.at(-1)?.[1]?.headers).toEqual({ Authorization: 'Bearer replacement-token', 'Content-Type': 'application/json' });
  });

  it('signs in again when a token is near expiry, the clock went back, or Google gave no usable lifetime', async () => {
    const start = Date.now();
    const clock = spyOn(Date, 'now');
    const running = spyOn(performance, 'now');
    // `laterMs` moves the wall clock, `ranMs` the time that really passed while the computer was awake.
    const signIns = async (name: string, expiresIn: unknown, laterMs: number, ranMs = laterMs) => {
      const fetchMock = mock(async (url: string) => url === TOKEN_URL
        ? Response.json({ access_token: 'token', expires_in: expiresIn })
        : Response.json({ results: [{ alternatives: [{ transcript: 'ok' }] }] }));
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const transcriber = createGoogleCloudSpeechTranscriber(CONFIG, credentialFor(`${name}@sample-project-123.iam.gserviceaccount.com`));
      clock.mockReturnValue(start);
      running.mockReturnValue(1_000);
      await transcriber.transcribe({ audio: new Uint8Array([1]), recognition: RECOGNITION });
      clock.mockReturnValue(start + laterMs);
      running.mockReturnValue(1_000 + ranMs);
      await transcriber.transcribe({ audio: new Uint8Array([2]), recognition: RECOGNITION });
      return tokenRequests(fetchMock);
    };
    try {
      expect(await signIns('inside', 3600, 3_539_000)).toBe(1);
      expect(await signIns('margin', 3600, 3_540_000)).toBe(2);
      expect(await signIns('clock', 3600, -1_000)).toBe(2);
      expect(await signIns('rollback', 3600, 2_700_000, 3_900_000)).toBe(2);
      expect(await signIns('slept', 3600, 7_200_000, 60_000)).toBe(2);
      expect(await signIns('missing', undefined, 0)).toBe(2);
      expect(await signIns('text', '3600', 0)).toBe(2);
    } finally {
      clock.mockRestore();
      running.mockRestore();
    }
  });

  it('does not keep a new token that Google rejects', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof mock>;
    let rejected = true;
    fetchMock.mockImplementation(async (url: string) => url === TOKEN_URL ? Response.json({ access_token: 'token', expires_in: 3600 })
      : rejected ? new Response('', { status: 401 }) : Response.json({ results: [{ alternatives: [{ transcript: 'fixed' }] }] }));
    const transcriber = createGoogleCloudSpeechTranscriber(CONFIG, credentialFor('rejected@sample-project-123.iam.gserviceaccount.com'));
    await expect(transcriber.transcribe({ audio: new Uint8Array([1]), recognition: RECOGNITION })).rejects.toThrow('rejected');
    rejected = false;
    await expect(transcriber.transcribe({ audio: new Uint8Array([2]), recognition: RECOGNITION })).resolves.toBe('fixed');
    expect(tokenRequests(fetchMock)).toBe(2);
  });

  it('never reuses a token minted for different credentials', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof mock>;
    fetchMock.mockResolvedValueOnce(Response.json({ access_token: 'token-for-first', expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ results: [{ alternatives: [{ transcript: 'first' }] }] }))
      .mockResolvedValueOnce(Response.json({ access_token: 'token-for-second', expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ results: [{ alternatives: [{ transcript: 'second' }] }] }));
    await createGoogleCloudSpeechTranscriber(CONFIG, credentialFor('first@sample-project-123.iam.gserviceaccount.com'))
      .transcribe({ audio: new Uint8Array([1]), recognition: RECOGNITION });
    await expect(createGoogleCloudSpeechTranscriber(CONFIG, credentialFor('second@sample-project-123.iam.gserviceaccount.com'))
      .transcribe({ audio: new Uint8Array([2]), recognition: RECOGNITION })).resolves.toBe('second');
    expect(tokenRequests(fetchMock)).toBe(2);
    expect(fetchMock.mock.calls.at(-1)?.[1]?.headers).toMatchObject({ Authorization: 'Bearer token-for-second' });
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
