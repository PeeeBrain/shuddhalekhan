import { nimLocale as sharedNimLocale } from '@shuddhalekhan/shared/languages';
import { z } from 'zod';
import { bearerHeaders, parseResponse, readJSON, request, requestFailed, RequestFailedError, type Fetch } from './network';
import { validSecretHeader, type MobileSettings } from './settings';
import { dictionaryTerms, googleServiceAccountSchema } from './validation';
import { languageBase, languageLocale, normalizeLanguage } from './languages';
import { transcriptionEndpoint, recordingLimits, refuseM4A, type RecordingFormat } from './providers';
import { sarvamLanguageCode, sarvamRequestMode } from '@shuddhalekhan/shared/sarvam';
import { loadRomanizer } from '@shuddhalekhan/shared/romanize';

type SignGoogleJwt = (privateKey: string, input: string) => Promise<string>;

/**
 * One recording → one provider request. Language is a hint unless the provider requires it.
 * `format` is the container `audio` was recorded in; it names the upload, so it must match the bytes.
 */
export async function transcribe({ audio, format, settings, signal, fetch, signGoogleJwt }: {
  audio: Blob;
  format: RecordingFormat;
  settings: MobileSettings;
  signal: AbortSignal;
  fetch: Fetch;
  signGoogleJwt?: SignGoogleJwt;
}): Promise<string> {
  signal.throwIfAborted();
  const provider = settings.transcriptionProvider;
  const language = normalizeLanguage(settings.language);
  const terms = dictionaryTerms(settings.dictionary);
  // Append the recording itself. React Native's `new Blob([file])` would upload the text "[object Object]".
  const fileName = `recording.${format}`;
  const send = (body: BodyInit, headers: Record<string, string>) => request({ fetch, endpoint: transcriptionEndpoint(settings),
    allowHTTP: settings.allowInsecureHTTP, signal, init: { method: 'POST', headers, body }, read: readJSON }).catch((error: unknown) => {
    // The status can also mean something other than the container, so keep it in the message.
    if (format === 'm4a' && error instanceof RequestFailedError && [400, 415, 422].includes(error.status)) {
      refuseM4A(provider);
      throw new Error(`${error.message} The next recording for this provider will be uncompressed. Record again.`);
    }
    throw error;
  });
  const requireKey = () => {
    if (!settings.transcriptionKey) throw new Error('Enter the transcription provider API key in Settings.');
    return settings.transcriptionKey;
  };
  let text: string;
  if (provider === 'google-cloud-speech-v2') {
    if (!language) throw new Error('Google Cloud Speech needs an explicit spoken language.');
    // Allow recorder latency after the 55-second stop point, staying below Google's one-minute limit.
    if (audio.size > recordingLimits[provider].maxBytes) throw new Error('Keep Google Cloud Speech recordings under 55 seconds.');
    const cachedToken = reusableGoogleToken(settings);
    const token = cachedToken ?? await googleAccessToken({ settings, signal, fetch, signGoogleJwt });
    const content = base64(new Uint8Array(await audio.arrayBuffer()));
    const body = JSON.stringify({ config: {
      // Google reads the decoding values from the WAV or M4A header.
      autoDecodingConfig: {}, languageCodes: [languageLocale(language)], model: settings.transcriptionModel,
      ...(terms.length ? { adaptation: { phraseSets: [{ inlinePhraseSet: { phrases: terms.map(value => ({ value })) } }] } } : {}),
    }, content });
    const sendWith = (key: string) => send(body, { 'Content-Type': 'application/json', ...bearerHeaders(key) }).catch((error: unknown) => {
      if (error instanceof Error && error.message === requestFailed(401)) dropGoogleToken(key);
      throw error;
    });
    const data = await sendWith(token).catch(async (error: unknown) => {
      // Google can revoke a token before its expiry: replace a rejected cached token once. A rejected new token fails as before.
      if (cachedToken === null || !(error instanceof Error) || error.message !== requestFailed(401)) throw error;
      return sendWith(await googleAccessToken({ settings, signal, fetch, signGoogleJwt }));
    });
    const result = parseResponse(z.object({ results: z.array(z.object({ alternatives: z.array(z.object({ transcript: z.string() })).default([]) })).default([]) }), data);
    text = result.results.map(result => result.alternatives[0]?.transcript ?? '').join(' ');
  } else if (provider === 'azure-speech') {
    const form = new FormData();
    form.append('audio', audio, fileName);
    form.append('definition', JSON.stringify({ ...(language ? { locales: [languageLocale(language)] } : {}),
      ...(terms.length ? { phraseList: { phrases: terms } } : {}) }));
    const data = await send(form, { 'Ocp-Apim-Subscription-Key': requireKey() });
    text = parseResponse(z.object({ combinedPhrases: z.array(z.object({ text: z.string() })) }), data).combinedPhrases.map(phrase => phrase.text).join('\n');
  } else if (provider === 'sarvam') {
    if (audio.size > recordingLimits[provider].maxBytes) throw new Error('Keep Sarvam recordings under 30 seconds.');
    const code = language ? sarvamLanguageCode(languageBase(language)) : undefined;
    if (language && !code) throw new Error('Choose a language supported by Sarvam, or Auto-Detect.');
    const form = new FormData();
    form.append('file', audio, fileName);
    form.append('model', settings.transcriptionModel);
    form.append('mode', sarvamRequestMode({ mode: settings.sarvamMode, task: 'transcribe', script: settings.transcriptionScript }));
    if (code) form.append('language_code', code);
    if (settings.transcriptionModel === 'saaras:v4' && terms.length) form.append('keyterms', JSON.stringify(terms));
    const data = await send(form, { 'api-subscription-key': requireKey() });
    text = parseResponse(z.object({ transcript: z.string().max(200_000) }), data).transcript;
  } else {
    // OpenAI's multipart contract, shared by whisper.cpp, NVIDIA NIM, WhisperLiveKit, and custom servers.
    const form = new FormData();
    form.append('file', audio, fileName);
    if (settings.transcriptionModel && provider !== 'local-whisper-cpp') form.append('model', settings.transcriptionModel);
    form.append('response_format', 'json');
    if (language) form.append('language', provider === 'nvidia-speech-nim' ? nimLocale(language) : languageBase(language));
    if (provider === 'local-whisper-cpp') form.append('temperature', '0');
    const dictionary = provider !== 'whisper-live-kit' && (provider !== 'nvidia-speech-nim' || settings.nimDictionary);
    if (dictionary && settings.dictionary.trim()) form.append('prompt', settings.dictionary.trim());
    const auth = provider === 'openai' ? 'bearer' : provider === 'local-whisper-cpp' ? 'none' : settings.transcriptionAuth;
    let headers: Record<string, string> = {};
    if (auth === 'bearer') headers = bearerHeaders(provider === 'openai' ? requireKey() : settings.transcriptionKey);
    else if (auth === 'header' && provider !== 'whisper-live-kit') {
      if (!validSecretHeader(settings.transcriptionHeaderName)) throw new Error('Enter a valid secret header name.');
      headers = { [settings.transcriptionHeaderName]: requireKey() };
    }
    const data = await send(form, headers);
    text = parseResponse(z.object({ text: z.string().max(200_000) }), data).text;
  }
  return validateTranscript(text);
}

/**
 * Writes an endpoint transcript in the output script. Sarvam writes it itself; everyone else's Devanagari is
 * romanized here, after Dictation formatting, so Vocabulary still matches the words as spoken.
 */
export async function inOutputScript(text: string, settings: MobileSettings): Promise<string> {
  if (settings.transcriptionProvider === 'sarvam' || settings.transcriptionScript === 'native') return text;
  return (await loadRomanizer())(text, settings.language);
}

export function validateTranscript(text: string, local = false): string {
  if (!text.trim()) throw new Error('No speech was recognized. Record again.');
  if (text.length > 200_000) throw new Error(local ? 'The local transcript is too large. Record a shorter clip.' : 'The transcript is too large. Record a shorter clip.');
  return text.trim();
}

/** NVIDIA Riva names Spanish and Portuguese by their American locales. */
function nimLocale(language: string): string {
  return sharedNimLocale(language, languageLocale(language));
}

/** Exchanges a natively signed service-account JWT for a one-hour token. */
async function googleAccessToken({ settings, signal, fetch, signGoogleJwt }: {
  settings: MobileSettings; signal: AbortSignal; fetch: Fetch; signGoogleJwt?: SignGoogleJwt;
}): Promise<string> {
  if (!settings.googleServiceAccount) throw new Error('Paste your Google service-account JSON in Settings.');
  if (!signGoogleJwt) throw new Error('Install the updated app to use a Google service account.');
  let raw: unknown;
  try { raw = JSON.parse(settings.googleServiceAccount); } catch { /* Reported below without echoing the secret. */ }
  const parsed = googleServiceAccountSchema.safeParse(raw);
  if (!parsed.success) throw new Error('Paste valid Google service-account JSON in Settings.');
  // Always Google's token endpoint: a pasted document's token_uri must not receive a signed assertion.
  const tokenEndpoint = 'https://oauth2.googleapis.com/token';
  const requestedAt: TokenClock = { wall: Date.now(), running: performance.now() };
  const now = Math.floor(requestedAt.wall / 1000);
  const encode = (value: unknown) => base64(new TextEncoder().encode(JSON.stringify(value))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const input = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iss: parsed.data.client_email,
    scope: 'https://www.googleapis.com/auth/cloud-platform', aud: tokenEndpoint, iat: now, exp: now + 3600 })}`;
  const signature = await signGoogleJwt(parsed.data.private_key, input);
  signal.throwIfAborted();
  const data = await request({ fetch, endpoint: tokenEndpoint, allowHTTP: false, signal,
    init: { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${input}.${signature}` }).toString() },
    read: readJSON }).catch((error: unknown) => {
    if (signal.aborted || !(error instanceof Error)) throw error;
    throw new Error(`Google authentication: ${error.message}`);
  });
  const token = parseResponse(z.object({ access_token: z.string().min(1).max(4096), expires_in: z.unknown().optional() }), data);
  rememberGoogleToken(settings.googleServiceAccount, token.access_token, token.expires_in, requestedAt);
  return token.access_token;
}

/**
 * Google's token for the pasted service account, memory only. The pasted text is compared as it is because the app has
 * no hash primitive; the cache keeps that text only until the next Google token replaces it, and never logs it.
 */
let googleTokenCache: { credential: string; token: string; issuedAt: TokenClock; lifetimeMs: number } | null = null;
const GOOGLE_TOKEN_MARGIN_MS = 60_000;

/** The wall clock can be set back and `performance.now()` can stop while the phone sleeps, so a token's age is the larger of the two. */
interface TokenClock { wall: number; running: number }

/** Null unless the cached token was minted for this credential and is inside its lifetime; a clock set back past its issue counts as expired. */
function reusableGoogleToken(settings: MobileSettings): string | null {
  const cached = googleTokenCache;
  if (!cached || cached.credential !== settings.googleServiceAccount) return null;
  const wallAge = Date.now() - cached.issuedAt.wall;
  if (wallAge < 0 || Math.max(wallAge, performance.now() - cached.issuedAt.running) >= cached.lifetimeMs) return null;
  return cached.token;
}

function dropGoogleToken(token: string): void {
  if (googleTokenCache?.token === token) googleTokenCache = null;
}

/** A missing, non-numeric or too-short lifetime is not cached, so the next dictation signs a new assertion as before. */
function rememberGoogleToken(credential: string, token: string, expiresIn: unknown, issuedAt: TokenClock): void {
  if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn * 1000 <= GOOGLE_TOKEN_MARGIN_MS) return;
  googleTokenCache = { credential, token, issuedAt, lifetimeMs: expiresIn * 1000 - GOOGLE_TOKEN_MARGIN_MS };
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(binary);
}
