import { parseGoogleServiceAccount, type GoogleServiceAccount } from '../shared/google-service-account';
export { parseGoogleServiceAccount } from '../shared/google-service-account';
import { DESKTOP_LANGUAGE_LOCALES } from '@shuddhalekhan/shared/languages';
import { createHash, createSign } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import type { GoogleCloudSpeechProviderConfig } from '../types/ipc';
import {
  applicationDefaultCredentialPaths,
  cleanFillerWords,
  failureForHttpStatus,
  recordingUpload,
  type RecognitionSettings,
  type Transcriber,
  TranscriptionFailure,
} from './transcription';

type AuthorizedUser = {
  type: 'authorized_user';
  client_id: string;
  client_secret: string;
  refresh_token: string;
  token_uri?: string;
};

export function buildGoogleRecognizeEndpoint(config: GoogleCloudSpeechProviderConfig): string {
  const project = encodeURIComponent(config.project.trim());
  const location = encodeURIComponent(config.location.trim());
  return `https://speech.googleapis.com/v2/projects/${project}/locations/${location}/recognizers/_:recognize`;
}

export function createGoogleCloudSpeechTranscriber(
  config: GoogleCloudSpeechProviderConfig,
  savedCredential: string | null,
): Transcriber {
  const adc = config.credentialSource === 'adc' ? loadApplicationDefaultCredential() : null;
  return {
    id: 'google-cloud-speech-v2',
    capabilities: { maxDurationSeconds: 55 },
    acceptsCompressedAudio: true,
    async transcribe({ audio, compressedAudio, recognition, signal }) {
      if (recognition.task === 'translate') {
        throw new TranscriptionFailure('model', 'Google Cloud Speech-to-Text v2 synchronous recognition does not translate audio.');
      }
      if (recognition.language === 'auto') {
        throw new TranscriptionFailure('model', 'Google Cloud Speech-to-Text v2 requires an explicit spoken language in Shuddhalekhan.');
      }
      const credential = config.credentialSource === 'service-account'
        ? (savedCredential ? parseGoogleServiceAccount(savedCredential) : null)
        : adc;
      if (!credential) {
        throw new TranscriptionFailure('authentication', config.credentialSource === 'service-account'
          ? 'Google service-account credentials are not configured. Import them in Settings.'
          : 'Application Default Credentials could not be found. Configure ADC before recording.');
      }
      const upload = recordingUpload({ audio, compressedAudio }).bytes;
      const cachedToken = cachedAccessToken(credential);
      const recognizeWith = async (accessToken: string) => {
        try {
          return await recognize(upload, recognition, config, accessToken, signal);
        } catch (error) {
          if (error instanceof TranscriptionFailure && error.status === 401) dropAccessToken(accessToken);
          throw error;
        }
      };
      if (cachedToken === null) return recognizeWith(await obtainAccessToken(credential, signal));
      try {
        return await recognizeWith(cachedToken);
      } catch (error) {
        // Google can revoke a token before its stated expiry. Replace a rejected cached token once; a rejected new token fails as before.
        if (!(error instanceof TranscriptionFailure) || error.status !== 401) throw error;
        return recognizeWith(await obtainAccessToken(credential, signal));
      }
    },
  };
}

function loadApplicationDefaultCredential(): GoogleServiceAccount | AuthorizedUser | null {
  for (const path of applicationDefaultCredentialPaths()) {
    try {
      if (!existsSync(path)) continue;
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as GoogleServiceAccount | AuthorizedUser;
      if (parsed.type === 'service_account' || parsed.type === 'authorized_user') return parsed;
    } catch {
      // Continue without exposing paths or credential contents.
    }
  }
  return null;
}

/**
 * The most recent Google access token, memory only. Keyed by a hash of the credential that minted it, so a changed
 * file or account never reuses it. Reused until ACCESS_TOKEN_MARGIN_MS before Google's stated expiry.
 */
let accessTokenCache: { key: string; token: string; issuedAt: TokenClock; lifetimeMs: number } | null = null;
const ACCESS_TOKEN_MARGIN_MS = 60_000;

/** The wall clock can be set back and `performance.now()` can stop while the computer sleeps, so a token's age is the larger of the two. */
interface TokenClock { wall: number; running: number }
const readClock = (): TokenClock => ({ wall: Date.now(), running: performance.now() });

function credentialCacheKey(credential: GoogleServiceAccount | AuthorizedUser): string {
  return createHash('sha256').update(JSON.stringify(credential)).digest('hex');
}

/** Null unless the cached token belongs to this credential and is inside its lifetime; a clock set back past its issue counts as expired. */
function cachedAccessToken(credential: GoogleServiceAccount | AuthorizedUser): string | null {
  const cached = accessTokenCache;
  if (!cached) return null;
  const now = readClock();
  const wallAge = now.wall - cached.issuedAt.wall;
  if (wallAge < 0 || Math.max(wallAge, now.running - cached.issuedAt.running) >= cached.lifetimeMs || cached.key !== credentialCacheKey(credential)) return null;
  return cached.token;
}

function dropAccessToken(token: string): void {
  if (accessTokenCache?.token === token) accessTokenCache = null;
}

/** A missing, non-numeric or too-short lifetime is not cached, so the next dictation fetches a token as before. */
function rememberAccessToken(credential: GoogleServiceAccount | AuthorizedUser, token: string, expiresIn: unknown, issuedAt: TokenClock): void {
  if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn * 1000 <= ACCESS_TOKEN_MARGIN_MS) return;
  accessTokenCache = { key: credentialCacheKey(credential), token, issuedAt, lifetimeMs: expiresIn * 1000 - ACCESS_TOKEN_MARGIN_MS };
}

async function obtainAccessToken(
  credential: GoogleServiceAccount | AuthorizedUser,
  signal?: AbortSignal,
): Promise<string> {
  const requestedAt = readClock();
  const form = new URLSearchParams();
  let tokenUri: string;
  if (credential.type === 'service_account') {
    tokenUri = credential.token_uri;
    const now = Math.floor(Date.now() / 1000);
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
      iss: credential.client_email,
      scope: 'https://www.googleapis.com/auth/cloud-platform',
      aud: tokenUri,
      iat: now,
      exp: now + 3600,
    })}`;
    const signer = createSign('RSA-SHA256');
    signer.update(unsigned);
    const assertion = `${unsigned}.${signer.sign(credential.private_key, 'base64url')}`;
    form.set('grant_type', 'urn:ietf:params:oauth:grant-type:jwt-bearer');
    form.set('assertion', assertion);
  } else {
    tokenUri = credential.token_uri || 'https://oauth2.googleapis.com/token';
    form.set('grant_type', 'refresh_token');
    form.set('client_id', credential.client_id);
    form.set('client_secret', credential.client_secret);
    form.set('refresh_token', credential.refresh_token);
  }

  let response: Response;
  try {
    response = await fetch(tokenUri, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form, signal });
  } catch {
    throw new TranscriptionFailure('network', 'Could not reach Google authentication services. Check the network connection.');
  }
  if (!response.ok) throw failureForHttpStatus(response.status, 'Google Cloud authentication');
  let data: unknown;
  try { data = await response.json(); } catch { data = null; }
  const token = data && typeof data === 'object' ? (data as { access_token?: unknown }).access_token : null;
  if (typeof token !== 'string' || !token) {
    throw new TranscriptionFailure('authentication', 'Google Cloud authentication returned an invalid response.');
  }
  rememberAccessToken(credential, token, data && typeof data === 'object' ? (data as { expires_in?: unknown }).expires_in : undefined, requestedAt);
  return token;
}

async function recognize(
  audio: Uint8Array,
  recognition: RecognitionSettings,
  config: GoogleCloudSpeechProviderConfig,
  accessToken: string,
  signal?: AbortSignal,
): Promise<string> {
  const requestConfig: Record<string, unknown> = {
    // The container declares its own decoding: a 16 kHz mono PCM16 WAV, or WebM/Opus when
    // the recording is uploaded compressed. autoDecodingConfig reads both from the header.
    autoDecodingConfig: {},
    languageCodes: [DESKTOP_LANGUAGE_LOCALES[recognition.language] ?? recognition.language],
    model: config.model.trim(),
    features: { enableAutomaticPunctuation: true },
  };
  if (recognition.dictionary.length) {
    requestConfig.adaptation = {
      phraseSets: [{ inlinePhraseSet: { phrases: recognition.dictionary.map((value) => ({ value })) } }],
    };
  }

  const send = () => fetch(buildGoogleRecognizeEndpoint(config), {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ config: requestConfig, content: Buffer.from(audio).toString('base64') }),
    signal,
  });
  let response: Response;
  try {
    response = await send();
    // Punctuation support varies by model and language. Preserve previously valid requests.
    if (response.status === 400 && !signal?.aborted) {
      delete requestConfig.features;
      response = await send();
    }
  } catch {
    throw new TranscriptionFailure('network', 'Could not reach Google Cloud Speech-to-Text. Check the network connection.');
  }
  if (!response.ok) throw failureForHttpStatus(response.status, 'Google Cloud Speech-to-Text');
  let data: unknown;
  try { data = await response.json(); } catch { data = null; }
  const results = data && typeof data === 'object' ? (data as { results?: unknown }).results : null;
  if (!Array.isArray(results)) throw new TranscriptionFailure('malformed-response', 'Google Cloud Speech-to-Text returned an invalid response.');
  const parts: string[] = [];
  for (const result of results) {
    const alternatives = result && typeof result === 'object' ? (result as { alternatives?: unknown }).alternatives : null;
    const transcript = Array.isArray(alternatives) && alternatives[0] && typeof alternatives[0] === 'object'
      ? (alternatives[0] as { transcript?: unknown }).transcript : null;
    if (typeof transcript !== 'string') throw new TranscriptionFailure('malformed-response', 'Google Cloud Speech-to-Text returned an invalid response.');
    if (transcript.trim()) parts.push(transcript.trim());
  }
  const text = parts.join(' ').trim();
  return recognition.removeFillerWords ? cleanFillerWords(text) : text;
}
