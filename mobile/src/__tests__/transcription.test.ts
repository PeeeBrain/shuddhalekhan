import { describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { transcribe } from '../transcription';
import { defaultSettings, type MobileSettings } from '../settings';
import { recordingLimitSeconds } from '../providers';

async function withServer<T>(
  handler: (request: Request) => Response | Promise<Response>,
  run: (url: string) => Promise<T>,
): Promise<T> {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: handler });
  try {
    return await run(`http://127.0.0.1:${server.port}`);
  } finally {
    await server.stop(true);
  }
}

function settings(endpoint: string, overrides: Partial<MobileSettings> = {}): MobileSettings {
  return {
    ...defaultSettings,
    transcriptionEndpoint: endpoint,
    transcriptionModel: 'whisper-test',
    transcriptionKey: 'transcription-secret',
    language: 'en',
    dictionary: '  Shuddhalekhan names  ',
    allowInsecureHTTP: true,
    ...overrides,
  };
}

function errorFrom<T>(promise: Promise<T>): Promise<Error> {
  return promise.then(
    () => { throw new Error('Expected the request to fail.'); },
    error => {
      if (error instanceof Error) return error;
      throw new Error('The request failed without an Error object.');
    },
  );
}

describe('transcription HTTP contract', () => {
  test('uploads audio and transcription options as multipart fields', async () => {
    let received: {
      method: string;
      authorization: string | null;
      contentType: string | null;
      model: FormDataEntryValue | null;
      responseFormat: FormDataEntryValue | null;
      language: FormDataEntryValue | null;
      prompt: FormDataEntryValue | null;
      file: { name: string; type: string; content: string } | null;
    } | null = null;
    await withServer(async request => {
      const form = await request.formData();
      const file = form.get('file');
      received = {
        method: request.method,
        authorization: request.headers.get('authorization'),
        contentType: request.headers.get('content-type'),
        model: form.get('model'),
        responseFormat: form.get('response_format'),
        language: form.get('language'),
        prompt: form.get('prompt'),
        file: file instanceof File ? { name: file.name, type: file.type, content: await file.text() } : null,
      };
      return Response.json({ text: '  recognized words  ' });
    }, async url => {
      const text = await transcribe({
        format: 'wav',
        audio: new Blob(['audio bytes'], { type: 'audio/wav' }),
        settings: settings(`${url}/inference`),
        signal: new AbortController().signal,
        fetch: globalThis.fetch,
      });
      expect(text).toBe('recognized words');
      expect(received?.method).toBe('POST');
      expect(received?.authorization).toBe('Bearer transcription-secret');
      expect(received?.contentType).toContain('multipart/form-data; boundary=');
      expect(received?.model).toBe('whisper-test');
      expect(received?.responseFormat).toBe('json');
      expect(received?.language).toBe('en');
      expect(received?.prompt).toBe('Shuddhalekhan names');
      expect(received?.file).toMatchObject({ name: 'recording.wav', content: 'audio bytes' });
      expect(['audio/wav', 'audio/x-wav']).toContain(received?.file?.type ?? '');
    });
  });

  test('does not expose malformed or failing endpoint response bodies', async () => {
    let requests = 0;
    await withServer(() => {
      requests++;
      return requests === 1
        ? new Response('{"text":', { headers: { 'Content-Type': 'application/json' } })
        : new Response('provider leaked transcription-secret and private transcript', { status: 503 });
    }, async url => {
      const invoke = () => transcribe({
        format: 'wav',
        audio: new Blob(['audio bytes'], { type: 'audio/wav' }),
        settings: settings(`${url}/inference`),
        signal: new AbortController().signal,
        fetch: globalThis.fetch,
      });
      const malformed = await errorFrom(invoke());
      expect(malformed.message).toBe('The endpoint returned invalid JSON.');
      expect(malformed.message).not.toContain('transcription-secret');
      expect(malformed.message).not.toContain('private transcript');

      const failed = await errorFrom(invoke());
      expect(failed.message).toBe('Request failed (HTTP 503).');
      expect(failed.message).not.toContain('transcription-secret');
      expect(failed.message).not.toContain('private transcript');
    });
  });

  test('rejects insecure HTTP unless the saved setting explicitly allows it', async () => {
    let requests = 0;
    await withServer(() => {
      requests++;
      return Response.json({ text: 'done' });
    }, async url => {
      const input = {
        audio: new Blob(['audio bytes'], { type: 'audio/wav' }), format: 'wav' as const,
        settings: settings(`${url}/inference`, { allowInsecureHTTP: false }),
        signal: new AbortController().signal,
        fetch: globalThis.fetch,
      };
      const failure = await errorFrom(transcribe(input));
      expect(failure.message).toBe('Use HTTPS, or explicitly allow unencrypted HTTP in Settings.');
      expect(requests).toBe(0);

      await expect(transcribe({ ...input, format: 'wav', settings: { ...input.settings, allowInsecureHTTP: true } })).resolves.toBe('done');
      expect(requests).toBe(1);
    });
  });

  test('does not forward bearer credentials across an HTTP redirect', async () => {
    const redirectAuthorizations: Array<string | null> = [];
    await withServer(request => {
      redirectAuthorizations.push(request.headers.get('authorization'));
      return new Response(null, { status: 204 });
    }, async targetUrl => {
      let sourceHits = 0;
      let sourceAuthorization: string | null = null;
      await withServer(request => {
        sourceHits++;
        sourceAuthorization = request.headers.get('authorization');
        return new Response(null, { status: 302, headers: { Location: `${targetUrl}/capture` } });
      }, async sourceUrl => {
        const failure = await errorFrom(transcribe({
          format: 'wav',
          audio: new Blob(['audio bytes'], { type: 'audio/wav' }),
          settings: settings(`${sourceUrl}/inference`),
          signal: new AbortController().signal,
          fetch: globalThis.fetch,
        }));
        expect(failure.message).toStartWith('Could not reach the endpoint.');
        expect(failure.message).not.toContain('transcription-secret');
        expect(sourceHits).toBe(1);
        expect(sourceAuthorization).toBe('Bearer transcription-secret');
        expect(redirectAuthorizations).toEqual([]);
      });
    });
  });
});

// Sarvam and Google are fixed HTTPS services; route their hosts to the local server and keep the path.
function viaLocal(base: string, hosts: string[] = []): typeof fetch {
  return Object.assign((input: RequestInfo | URL, init?: RequestInit) => {
    hosts.push(new URL(String(input)).host);
    return globalThis.fetch(String(input).replace(/^https:\/\/[^/]+/, base), init);
  }, { preconnect: globalThis.fetch.preconnect });
}

const audio = () => new Blob(['audio bytes'], { type: 'audio/wav' });

describe('provider request contracts', () => {
  test('Google signs a token request for the fixed audience, then recognizes on the regional host with the locale', async () => {
    const requests: { path: string; auth: string | null; body: string }[] = [];
    const signed: string[] = [];
    await withServer(async request => {
      const url = new URL(request.url);
      requests.push({ path: url.pathname, auth: request.headers.get('authorization'), body: await request.text() });
      return url.pathname === '/token' ? Response.json({ access_token: 'google-token' })
        : Response.json({ results: [{ alternatives: [{ transcript: 'hello' }] }, { alternatives: [{ transcript: 'there' }] }] });
    }, async url => {
      const hosts: string[] = [];
      // A pasted token_uri must never receive the signed assertion.
      const serviceAccount = JSON.stringify({ type: 'service_account', client_email: 'dictation@project.iam.gserviceaccount.com',
        private_key: '-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----\n', token_uri: 'https://attacker.example/token' });
      const text = await transcribe({ format: 'wav', audio: audio(), signal: new AbortController().signal, fetch: viaLocal(url, hosts),
        signGoogleJwt: async (_key, input) => { signed.push(input); return 'signature'; },
        settings: settings('', { transcriptionProvider: 'google-cloud-speech-v2', transcriptionModel: 'chirp_3', googleProject: 'my-project',
          googleLocation: 'us', googleServiceAccount: serviceAccount, language: 'en-IN', dictionary: 'Shuddhalekhan' }) });
      expect(text).toBe('hello there');
      expect(hosts).toEqual(['oauth2.googleapis.com', 'us-speech.googleapis.com']);
      const claims: unknown = JSON.parse(Buffer.from(signed[0]!.split('.')[1]!, 'base64url').toString());
      expect(claims).toMatchObject({ iss: 'dictation@project.iam.gserviceaccount.com', aud: 'https://oauth2.googleapis.com/token' });
      expect(new URLSearchParams(requests[0]!.body).get('assertion')).toBe(`${signed[0]}.signature`);
      expect(requests[1]).toMatchObject({ path: '/v2/projects/my-project/locations/us/recognizers/_:recognize', auth: 'Bearer google-token' });
      expect(JSON.parse(requests[1]!.body)).toEqual({ content: Buffer.from('audio bytes').toString('base64'), config: {
        autoDecodingConfig: {}, languageCodes: ['en-IN'], model: 'chirp_3',
        adaptation: { phraseSets: [{ inlinePhraseSet: { phrases: [{ value: 'Shuddhalekhan' }] } }] } } });
    });
  });

  test('Google accepts a late automatic stop but rejects audio beyond its synchronous limit before authentication', async () => {
    let uploads = 0;
    await withServer(async request => {
      if (new URL(request.url).pathname === '/token') return Response.json({ access_token: 'google-token' });
      await request.json();
      uploads++;
      return Response.json({ results: [{ alternatives: [{ transcript: 'kept dictation' }] }] });
    }, async url => {
      const config = settings('', { transcriptionProvider: 'google-cloud-speech-v2', googleProject: 'my-project',
        googleServiceAccount: JSON.stringify({ type: 'service_account', client_email: 'dictation@project.iam.gserviceaccount.com',
          private_key: '-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----\n' }) });
      let signatures = 0;
      const invoke = (seconds: number) => transcribe({ format: 'wav', settings: config, signal: new AbortController().signal, fetch: viaLocal(url),
        audio: new Blob([new Uint8Array(44 + seconds * 32_000)], { type: 'audio/wav' }),
        signGoogleJwt: async () => { signatures++; return 'signature'; } });
      await expect(invoke(recordingLimitSeconds(config) + 2)).resolves.toBe('kept dictation');
      await expect(invoke(60)).rejects.toThrow('Keep Google Cloud Speech recordings under 55 seconds.');
      expect(uploads).toBe(1);
      expect(signatures).toBe(1);
    });
  });

  describe('Google token reuse', () => {
    const googleCredential = (clientEmail: string) => JSON.stringify({ type: 'service_account', client_email: clientEmail,
      private_key: '-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----\n' });
    const googleSettings = (serviceAccount: string) => settings('', { transcriptionProvider: 'google-cloud-speech-v2',
      googleProject: 'my-project', googleLocation: 'us', googleServiceAccount: serviceAccount, language: 'en' });

    test('a later dictation with the same service account signs and exchanges nothing new', async () => {
      let tokenRequests = 0;
      let signatures = 0;
      await withServer(request => {
        if (new URL(request.url).pathname === '/token') { tokenRequests++; return Response.json({ access_token: 'reused', expires_in: 3600 }); }
        return Response.json({ results: [{ alternatives: [{ transcript: 'again' }] }] });
      }, async url => {
        const config = googleSettings(googleCredential('reuse@project.iam.gserviceaccount.com'));
        const dictate = () => transcribe({ audio: audio(), format: 'wav', settings: config, signal: new AbortController().signal, fetch: viaLocal(url),
          signGoogleJwt: async () => { signatures++; return 'signature'; } });
        await expect(dictate()).resolves.toBe('again');
        await expect(dictate()).resolves.toBe('again');
        expect(tokenRequests).toBe(1);
        expect(signatures).toBe(1);
      });
    });

    test('a cached token that Google rejects is replaced once, and the dictation still arrives', async () => {
      let revoked = false;
      let tokenRequests = 0;
      const authorizations: (string | null)[] = [];
      await withServer(request => {
        if (new URL(request.url).pathname === '/token') {
          tokenRequests++;
          return Response.json({ access_token: tokenRequests === 1 ? 'revoked' : 'replacement', expires_in: 3600 });
        }
        authorizations.push(request.headers.get('authorization'));
        if (revoked && request.headers.get('authorization') === 'Bearer revoked') return new Response('', { status: 401 });
        return Response.json({ results: [{ alternatives: [{ transcript: 'after rotation' }] }] });
      }, async url => {
        const config = googleSettings(googleCredential('revoked@project.iam.gserviceaccount.com'));
        const dictate = () => transcribe({ audio: audio(), format: 'wav', settings: config, signal: new AbortController().signal, fetch: viaLocal(url),
          signGoogleJwt: async () => 'signature' });
        await dictate();
        revoked = true;
        await expect(dictate()).resolves.toBe('after rotation');
        expect(tokenRequests).toBe(2);
        expect(authorizations.at(-1)).toBe('Bearer replacement');
      });
    });

    test('signs in again near expiry, after the clock goes back, or without a usable lifetime', async () => {
      const start = Date.now();
      const running = spyOn(performance, 'now');
      // `laterMs` moves the wall clock, `ranMs` the time that really passed while the phone was awake.
      const signIns = async (name: string, expiresIn: unknown, laterMs: number, ranMs = laterMs) => {
        let tokenRequests = 0;
        await withServer(request => {
          if (new URL(request.url).pathname === '/token') { tokenRequests++; return Response.json({ access_token: 'token', expires_in: expiresIn }); }
          return Response.json({ results: [{ alternatives: [{ transcript: 'ok' }] }] });
        }, async url => {
          const config = googleSettings(googleCredential(`${name}@project.iam.gserviceaccount.com`));
          const dictate = () => transcribe({ audio: audio(), format: 'wav', settings: config, signal: new AbortController().signal, fetch: viaLocal(url),
            signGoogleJwt: async () => 'signature' });
          setSystemTime(start);
          running.mockReturnValue(1_000);
          await dictate();
          setSystemTime(start + laterMs);
          running.mockReturnValue(1_000 + ranMs);
          await dictate();
        });
        return tokenRequests;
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
        setSystemTime();
        running.mockRestore();
      }
    });

    test('a new token that Google rejects is not kept', async () => {
      let rejected = true;
      let tokenRequests = 0;
      await withServer(request => {
        if (new URL(request.url).pathname === '/token') { tokenRequests++; return Response.json({ access_token: 'token', expires_in: 3600 }); }
        return rejected ? new Response('', { status: 401 }) : Response.json({ results: [{ alternatives: [{ transcript: 'fixed' }] }] });
      }, async url => {
        const config = googleSettings(googleCredential('rejected@project.iam.gserviceaccount.com'));
        const dictate = () => transcribe({ audio: audio(), format: 'wav', settings: config, signal: new AbortController().signal, fetch: viaLocal(url),
          signGoogleJwt: async () => 'signature' });
        await expect(dictate()).rejects.toThrow('HTTP 401');
        rejected = false;
        await expect(dictate()).resolves.toBe('fixed');
        expect(tokenRequests).toBe(2);
      });
    });

    test('a different service account never reuses the earlier token', async () => {
      let tokenRequests = 0;
      await withServer(request => {
        if (new URL(request.url).pathname === '/token') { tokenRequests++; return Response.json({ access_token: `token-${tokenRequests}`, expires_in: 3600 }); }
        return Response.json({ results: [{ alternatives: [{ transcript: 'ok' }] }] });
      }, async url => {
        const dictate = (clientEmail: string) => transcribe({ audio: audio(), format: 'wav', settings: googleSettings(googleCredential(clientEmail)),
          signal: new AbortController().signal, fetch: viaLocal(url), signGoogleJwt: async () => 'signature' });
        await dictate('first@project.iam.gserviceaccount.com');
        await dictate('second@project.iam.gserviceaccount.com');
        expect(tokenRequests).toBe(2);
      });
    });
  });
});

describe('compressed recordings', () => {
  test('a compressed recording is uploaded as itself, named as M4A', async () => {
    const recording = new Blob([new Uint8Array(4_000)], { type: 'audio/mp4' });
    const uploads: { name: string; bytes: number }[] = [];
    // On iOS the recording is an Expo File, which React Native's Blob constructor would turn into text.
    const append = spyOn(FormData.prototype, 'append');
    try {
      await withServer(async request => {
        const file = (await request.formData()).get('file');
        if (!(file instanceof File)) throw new Error('The upload was not a file.');
        uploads.push({ name: file.name, bytes: file.size });
        return Response.json({ text: 'compressed words' });
      }, async url => {
        await expect(transcribe({ audio: recording, format: 'm4a', settings: settings(`${url}/inference`), signal: new AbortController().signal, fetch: globalThis.fetch }))
          .resolves.toBe('compressed words');
      });
      expect(append.mock.calls.find(call => call[0] === 'file')?.[1]).toBe(recording);
    } finally {
      append.mockRestore();
    }
    expect(uploads).toEqual([{ name: 'recording.m4a', bytes: 4_000 }]);
  });
});
