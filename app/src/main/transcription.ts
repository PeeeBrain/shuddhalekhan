import { randomUUID } from 'crypto';
import { providerCredentialKind } from '../shared/transcription-credential';
import { isValidHttpFieldName } from '@shuddhalekhan/shared/validation';
import { validateAzureSpeechSettings, validateGoogleCloudSpeechSettings, validateNvidiaSpeechNimSettings, validateWhisperLiveKitSettings, validateLocalWhisperSettings } from '../shared/transcription-validation';
import { getSarvamSettingsErrors } from '@shuddhalekhan/shared/sarvam';
import type { TranscriptScript } from '@shuddhalekhan/shared/romanize';
import { existsSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import type { TranscriptionProviderId } from '../types/ipc';

/** Where gcloud keeps Application Default Credentials, in lookup order. */
export function applicationDefaultCredentialPaths(): string[] {
  const configDir = process.env.CLOUDSDK_CONFIG || join(
    process.platform === 'win32'
      ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
      : join(homedir(), '.config'),
    'gcloud',
  );
  return [
    process.env.GOOGLE_APPLICATION_CREDENTIALS,
    join(configDir, 'application_default_credentials.json'),
  ].filter((value): value is string => Boolean(value));
}
import { getTranscriptionDictionaryError, resolveTranscriptionFeatures } from '../shared/transcription-features';
export type { TranscriptionProviderId } from '../types/ipc';

export interface TranscriptionCapabilities {
  maxDurationSeconds: number | null;
}

export interface RecognitionSettings {
  language: string;
  task: 'transcribe' | 'translate';
  script: TranscriptScript;
  dictionary: string[];
  removeFillerWords: boolean;
}

/**
 * A provider request whose file part is written while the recording is still going. The request
 * is open from `startLiveUpload` on; nothing reaches the provider as a finished body unless
 * `finish()` is called, so an upload that is aborted or never finished is never completed.
 */
export interface LiveAudioUpload {
  /** Sends the next bytes of the file part. False once the upload has stopped taking bytes; `finish()` then rejects. */
  write(bytes: Uint8Array): boolean;
  /** Ends the file and resolves with the text. Rejects on any failure, including an answer that came before the end. */
  finish(): Promise<string>;
  /** Stops the request without ending the file, so the provider never sees a finished body. Idempotent. */
  abort(): void;
}

export interface LiveUploadRequest {
  recognition: RecognitionSettings;
  /** The upload stops when this aborts (cancel, renderer crash, quit). */
  signal: AbortSignal;
}

export interface TranscriptionRequest {
  /** The recording as 16 kHz mono PCM16 WAV: what every provider accepts, and the fallback. */
  audio: Uint8Array<ArrayBuffer>;
  /** The same recording as Opus in WebM. Only providers with `acceptsCompressedAudio` read it. */
  compressedAudio?: Uint8Array<ArrayBuffer>;
  /**
   * The same WebM, already uploading while the recording ran. Its answer is used when it succeeds;
   * otherwise the complete upload above runs with the usual rules.
   */
  liveUpload?: LiveAudioUpload | null;
  /** Set for a clip the silence gate would discard. Recognizing it only as WAV does not show the provider cannot read WebM. */
  nearSilent?: boolean;
  recognition: RecognitionSettings;
  /** Aborts in-flight provider requests and prevents further ones (auth, retries). */
  signal?: AbortSignal;
}

export interface StreamingTranscriptSnapshot {
  sequence: number;
  committed: string;
  tentative: string;
}

export interface StreamingTranscriptionSession {
  send(pcm: Uint8Array): Promise<void>;
  finish(): Promise<string>;
  cancel(): void;
}

export interface StreamingTranscriptionRequest {
  recognition: RecognitionSettings;
  onSnapshot: (snapshot: StreamingTranscriptSnapshot) => void;
}

/**
 * Decodes a recording while it is still captured: `push` takes the capture's PCM16 in order, and `finish` resolves
 * the whole recording's text, or null when the caller must decode the whole recording itself.
 */
export interface PieceSession {
  /** Samples the recording's start the pieces do not cover (its pre-roll), judged at the first cut; null until then or once dead. */
  readonly head: number | null;
  push(pcm: Uint8Array): void;
  finish(recordingBytes: number, signal: AbortSignal): Promise<string | null>;
  cancel(): void;
}

export interface Transcriber {
  readonly id: TranscriptionProviderId;
  readonly capabilities: TranscriptionCapabilities;
  /** The provider documents WebM/Opus uploads and reads `compressedAudio` when it is present. */
  readonly acceptsCompressedAudio?: boolean;
  readonly transportCapabilities?: import('../types/ipc').TranscriptionTransportCapabilities;
  transcribe(request: TranscriptionRequest): Promise<string>;
  startStreaming?(request: StreamingTranscriptionRequest): StreamingTranscriptionSession;
  /** Null leaves the recording to the single decode after stop. `headOf` judges the pre-roll of the recording so far. */
  startPieces?(recognition: RecognitionSettings, headOf: (pcm: Int16Array) => number): PieceSession | null;
  /**
   * Opens the provider request before the recording ends, for providers that accept a body whose
   * file part arrives as it is recorded. Null when the request cannot be opened now (no key, an
   * unsupported option); the recording then uses the complete upload.
   */
  startLiveUpload?(request: LiveUploadRequest): LiveAudioUpload | null;
}

export type TranscriptionFailureCategory =
  | 'authentication'
  | 'model'
  | 'endpoint'
  | 'rate-limit'
  | 'network'
  | 'malformed-response'
  | 'unknown';


export function buildOpenAiEndpoint(baseUrl: string, task?: 'transcribe' | 'translate'): string {
  const normalized = baseUrl.replace(/\/+$/, '');
  const suffix = task === 'translate' ? '/audio/translations' : '/audio/transcriptions';
  if (normalized.endsWith(suffix)) return normalized;
  return `${normalized}${suffix}`;
}


export { isValidHttpFieldName } from '@shuddhalekhan/shared/validation';

export function validateProviderReadiness(
  providerId: TranscriptionProviderId,
  config: import('../types/ipc').AppConfig,
  vault: { read: (id: string) => string | null },
): string[] {
  const credentialKind = providerCredentialKind(config, providerId);
  const readCredential = () => credentialKind ? vault.read(credentialKind) : null;
  const errors: string[] = [];
  const features = resolveTranscriptionFeatures(config);
  if (config.task === 'translate' && !features.translation) errors.push('Translation is not supported by the selected provider and model.');
  if (features.language.kind === 'select' && config.language === 'auto' && !features.automaticLanguageDetection) {
    errors.push('Choose an explicit spoken language for this provider.');
  }
  if (providerId === 'managed-local' && config.transcription.activeProvider === 'managed-local' && features.language.kind === 'select'
    && features.language.codes && config.language !== 'auto' && !features.language.codes.includes(config.language.split('-')[0])) {
    errors.push('The selected local model does not transcribe this spoken language. Choose another in Settings.');
  }
  const dictionaryError = getTranscriptionDictionaryError(config);
  if (dictionaryError && providerId !== 'managed-local') errors.push(dictionaryError);

  if (providerId === 'local-whisper-cpp') {
    const { endpoint } = config.transcription.providers.localWhisperCpp;
    if (!endpoint.trim()) errors.push('Local endpoint is not configured.');
    else if (validateLocalWhisperSettings({ endpoint }).length > 0) errors.push('Local endpoint is invalid.');
  }

  if (providerId === 'openai') {
    const { baseUrl, model } = config.transcription.providers.openai;
    if (!baseUrl.trim()) errors.push('OpenAI base URL is not configured.');
    if (!model.trim()) errors.push('OpenAI model is not configured.');
    const apiKey = readCredential();
    if (!apiKey) errors.push('OpenAI API key is not configured. Save one in Settings.');
  }

  if (providerId === 'sarvam') {
    errors.push(...getSarvamSettingsErrors(config.transcription.providers.sarvam, config.language, config.dictionary));
    if (!readCredential()) errors.push('Sarvam API key is not configured. Save one in Settings.');
  }

  if (providerId === 'azure-speech') {
    const azure = config.transcription.providers.azureSpeech;
    errors.push(...validateAzureSpeechSettings(azure));
    if (!readCredential()) {
      errors.push('Microsoft Azure Speech key is not configured. Save one in Settings.');
    }
    if (config.task === 'translate') {
      errors.push('Translation is not supported by Microsoft Azure Speech Fast Transcription.');
    }
  }

  if (providerId === 'google-cloud-speech-v2') {
    const google = config.transcription.providers.googleCloudSpeech;
    errors.push(...validateGoogleCloudSpeechSettings(google));
    if (google.credentialSource === 'service-account' && !readCredential()) {
      errors.push('Google service-account credentials are not configured. Import them in Settings.');
    }
    if (google.credentialSource === 'adc') {
      if (!applicationDefaultCredentialPaths().some((path) => existsSync(path))) {
        errors.push('Application Default Credentials could not be found. Configure ADC before recording.');
      }
    }
    if (config.language === 'auto') errors.push('Google Cloud Speech-to-Text requires an explicit spoken language.');
    if (config.task === 'translate') errors.push('Translation is not supported by Google Cloud Speech-to-Text synchronous recognition.');
  }

  if (providerId === 'nvidia-speech-nim') {
    const nim = config.transcription.providers.nvidiaSpeechNim;
    errors.push(...validateNvidiaSpeechNimSettings(nim));
    if (nim.auth === 'bearer' && !readCredential()) errors.push('NVIDIA Speech NIM Bearer token is not configured.');
    if (nim.auth === 'header' && !readCredential()) errors.push('NVIDIA Speech NIM custom header secret is not configured.');
    if (nim.auth === 'header' && !isValidHttpFieldName(nim.headerName.trim())) errors.push('NVIDIA Speech NIM header name is invalid.');
    if (config.language === 'auto' && !nim.supportsAutomaticLanguageDetection) errors.push('Automatic language detection is not enabled for this NIM model.');
    if (config.task === 'translate' && !nim.supportsTranslation) errors.push('Translation is not enabled for this NIM model.');
  }

  if (providerId === 'custom-open-ai-compatible') {
    const { endpoint, model, auth, headerName } = config.transcription.providers.customOpenAiCompatible;
    if (!endpoint.trim()) errors.push('Custom endpoint is not configured.');
    if (!model.trim()) errors.push('Custom model is not configured.');
    if (auth === 'bearer') {
      const token = readCredential();
      if (!token) errors.push('Bearer token is not configured.');
    }
    if (auth === 'header') {
      const secret = readCredential();
      if (!secret) errors.push('Custom header secret is not configured.');
      if (!headerName.trim()) errors.push('Header name is not configured.');
      else if (!isValidHttpFieldName(headerName.trim())) errors.push('Header name contains invalid characters.');
    }
  }

  if (providerId === 'whisper-live-kit') {
    const provider = config.transcription.providers.whisperLiveKit;
    errors.push(...validateWhisperLiveKitSettings(provider));
    if (provider.auth === 'bearer' && !readCredential()) {
      errors.push('WhisperLiveKit bearer token is not configured.');
    }
    if (config.task === 'translate') {
      errors.push('Translation is not supported by WhisperLiveKit batch transcription.');
    }
  }

  return errors;
}


export function failureForHttpStatus(
  status: number,
  providerName = 'The transcription provider',
): TranscriptionFailure {
  let category: TranscriptionFailureCategory = 'unknown';
  let message = `${providerName} could not complete the request.`;

  if (status === 401 || status === 403) {
    category = 'authentication';
    message = `${providerName} rejected authentication.`;
  } else if (status === 429) {
    category = 'rate-limit';
    message = `${providerName} rate limit was reached. Try again later.`;
  } else if (status === 404) {
    category = 'endpoint';
    message = `${providerName} endpoint was not found. Check provider settings.`;
  } else if (status === 400 || status === 422) {
    category = 'model';
    message = `${providerName} rejected the model or recognition settings.`;
  }

  return new TranscriptionFailure(category, message, status);
}

const FILLER_WORDS_PATTERN = /\b(um|uh|ah|er|hmm)\b([.,!?;])?/gi;

export function cleanFillerWords(text: string): string {
  let cleaned = text.replace(FILLER_WORDS_PATTERN, (_match, _word, punctuation: string | undefined) => {
    if (!punctuation || punctuation === ',') return '';
    return punctuation;
  });
  cleaned = cleaned.replace(/\s+/g, ' ');
  cleaned = cleaned.trim();
  cleaned = cleaned.replace(/\s+([.,!?;])/g, '$1');
  cleaned = cleaned.replace(/^[,\s]+/, '');
  return cleaned;
}

export function getSafeTranscriptionFailureMessage(error: unknown): string {
  return error instanceof TranscriptionFailure
    ? error.message
    : 'Transcription failed unexpectedly. Check provider settings and try again.';
}

export async function checkServerReachability(
  endpoint: string,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  if (validateLocalWhisperSettings({ endpoint }).length > 0) return false;
  try {
    await fetcher(endpoint, { method: 'HEAD' });
    return true;
  } catch {
    return false;
  }
}

/** The bytes one provider request uploads, with the media type and file name its API expects. */
export interface AudioUpload {
  bytes: Uint8Array<ArrayBuffer>;
  mediaType: 'audio/wav' | 'audio/webm';
  fileName: 'audio.wav' | 'audio.webm';
}

export function wavUpload(audio: Uint8Array<ArrayBuffer>): AudioUpload {
  return { bytes: audio, mediaType: 'audio/wav', fileName: 'audio.wav' };
}

/** The recording's compressed form when the request carries one, otherwise its WAV. */
export function recordingUpload(request: Pick<TranscriptionRequest, 'audio' | 'compressedAudio'>): AudioUpload {
  if (request.compressedAudio) {
    return { bytes: request.compressedAudio, mediaType: 'audio/webm', fileName: 'audio.webm' };
  }
  return wavUpload(request.audio);
}

/** Providers that rejected a compressed upload in this process; their recordings send WAV until restart. */
const compressedRejectedProviders = new Set<TranscriptionProviderId>();
/** Statuses that mean the provider did not accept the file's format (not its credentials, quota or availability). */
const COMPRESSED_REJECTED_STATUSES = new Set([400, 415, 422]);
/** Providers that did not answer a live upload with text but did answer the complete one; no live uploads until restart. */
const liveRefusedProviders = new Set<TranscriptionProviderId>();

/** True when this recording may go up compressed: the provider takes it and has not rejected it before. */
export function acceptsCompressedUpload(transcriber: Transcriber): boolean {
  return transcriber.acceptsCompressedAudio === true && !compressedRejectedProviders.has(transcriber.id);
}

/** True when this recording may stream up while it is recorded: compressed uploads are taken and no live upload was refused. */
export function acceptsLiveUpload(transcriber: Transcriber): boolean {
  return typeof transcriber.startLiveUpload === 'function' && acceptsCompressedUpload(transcriber)
    && !liveRefusedProviders.has(transcriber.id);
}

/**
 * How long a finished live upload may stay unanswered before the complete upload starts beside it.
 * Its connection is as old as the recording, so it can be dead without any error (the network changed,
 * the laptop slept); a new request finds a working one.
 */
export const LIVE_ANSWER_GRACE_MS = 10_000;

/**
 * One provider attempt. A live upload that was open during the recording is finished first. If it fails, or
 * stays unanswered for LIVE_ANSWER_GRACE_MS, the complete upload runs with the usual rules and the first text
 * wins; an empty or failed complete upload gives a live upload that is still open as long again, or until the caller's signal aborts after a rate limit. A provider that needed the complete upload, other than for a lost connection, is not offered live uploads again.
 */
export async function transcribeRecording(transcriber: Transcriber, request: TranscriptionRequest): Promise<string> {
  const { liveUpload: live, ...complete } = request;
  if (!live) return transcribeCompleteUpload(transcriber, complete);
  const stopped = new AbortController();
  const signal = request.signal ? AbortSignal.any([request.signal, stopped.signal]) : stopped.signal;
  signal.addEventListener('abort', live.abort, { once: true });
  // Empty text from a live body is a failure: the complete upload decides whether the recording has speech.
  const liveText = live.finish().then((text) => {
    if (text.trim()) return text;
    throw new TranscriptionFailure('malformed-response', 'The live upload returned no text.');
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const grace = () => new Promise<null>((resolve) => {
    clearTimeout(timer);
    timer = setTimeout(resolve, LIVE_ANSWER_GRACE_MS, null);
  });
  let connectionLost = false;
  try {
    const text = await Promise.race([liveText, grace()]).catch((error: unknown) => {
      if (request.signal?.aborted) throw error;
      connectionLost = error instanceof TranscriptionFailure && error.category === 'network' && error.status === undefined;
      return null;
    });
    if (text !== null) return text;
    const liveResult = liveText.then(value => ({ value, live: true }));
    const completeResult = transcribeCompleteUpload(transcriber, { ...complete, signal }).then(async (value) => {
      const result = { value, live: false };
      if (value.trim()) return result;
      return await Promise.race([liveResult, grace()]).catch(() => null) ?? result;
    }, async (error: unknown) => {
      // The provider may still be working on the live upload. One that already failed ends this wait at once.
      // A rate limit can come from the live request itself, so that one has until the recording's own deadline.
      const rateLimited = error instanceof TranscriptionFailure && error.status === 429;
      const late = request.signal?.aborted ? null
        : await (rateLimited ? liveResult : Promise.race([liveResult, grace()])).catch(() => null);
      if (late) return late;
      throw error;
    });
    const first = await Promise.race([liveResult.catch(() => completeResult), completeResult]);
    if (!first.live && first.value.trim() && !connectionLost) {
      liveRefusedProviders.add(transcriber.id);
      console.info('Live upload did not give the text; sending complete uploads for later recordings', { provider: transcriber.id });
    }
    return first.value;
  } finally {
    clearTimeout(timer);
    stopped.abort();
  }
}

async function transcribeCompleteUpload(transcriber: Transcriber, request: TranscriptionRequest): Promise<string> {
  const wavRequest = { ...request, compressedAudio: undefined };
  if (!request.compressedAudio || !acceptsCompressedUpload(transcriber)) return transcriber.transcribe(wavRequest);
  const remember = (reason: Record<string, unknown>) => {
    compressedRejectedProviders.add(transcriber.id);
    console.info('Provider rejected a compressed upload; sending WAV for later recordings', { provider: transcriber.id, ...reason });
  };
  let text: string;
  try {
    text = await transcriber.transcribe(request);
  } catch (error) {
    // An answer without a transcript field is how Google reports that it recognized nothing.
    const unread = error instanceof TranscriptionFailure
      && (COMPRESSED_REJECTED_STATUSES.has(error.status ?? 0) || error.category === 'malformed-response');
    if (!unread || request.signal?.aborted) throw error;
    const wavText = await transcriber.transcribe(wavRequest);
    // Only a WAV that then succeeds shows the format was the problem, not the model or language. After an
    // answer without a transcript, success means text: a clip with no speech is unreadable in both formats.
    if (error.status !== undefined || (wavText.trim() && !request.nearSilent)) remember({ status: error.status });
    return wavText;
  }
  // A provider that cannot read the WebM may return nothing instead of an error.
  if (text.trim() || request.signal?.aborted) return text;
  const wavText = await transcriber.transcribe(wavRequest);
  // Empty for WebM and speech in WAV: the format was the problem. Empty for both: the speech was not recognized either way.
  if (wavText.trim() && !request.nearSilent) remember({ emptyCompressed: true });
  return wavText;
}

/** Text parts of a multipart request, in the order they are sent. */
export type MultipartField = readonly [name: string, value: string];

/**
 * A complete multipart POST. The file part goes first, as the providers always sent it.
 * Rejects only when the request cannot be sent or answered (callers map that to their message).
 */
export function postMultipart(
  url: string,
  headers: Record<string, string>,
  fields: readonly MultipartField[],
  file: AudioUpload,
  signal?: AbortSignal,
): Promise<Response> {
  const form = new FormData();
  form.append('file', new Blob([file.bytes], { type: file.mediaType }), file.fileName);
  for (const [name, value] of fields) form.append(name, value);
  return fetch(url, { method: 'POST', headers, body: form as unknown as BodyInit, signal });
}

/**
 * Bytes a live upload may hold before the provider reads them. Past this the upload is abandoned,
 * so a slow link cannot grow memory without limit; the recording then takes the complete upload.
 */
export const LIVE_BACKLOG_LIMIT_BYTES = 1024 * 1024;

/**
 * A multipart POST whose text parts are sent first and whose file part streams in as its bytes are
 * written. `read` turns the answer into text, as the complete request does. The body is ended only
 * by finish(); abort, the signal or a backlog past LIVE_BACKLOG_LIMIT_BYTES errors the body instead,
 * so the provider never receives the closing boundary of a recording that did not finish.
 */
export function openLiveUpload(options: {
  url: string;
  headers: Record<string, string>;
  fields: readonly MultipartField[];
  fileName: string;
  mediaType: string;
  unreachable: string;
  read: (response: Response) => Promise<string>;
  signal: AbortSignal;
}): LiveAudioUpload {
  const boundary = `----shuddhalekhan${randomUUID()}`;
  const encoder = new TextEncoder();
  const textParts = options.fields.map(([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`).join('');
  const fileHead = encoder.encode(`${textParts}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${options.fileName}"\r\nContent-Type: ${options.mediaType}\r\n\r\n`);
  const closing = encoder.encode(`\r\n--${boundary}--\r\n`);
  const requestAbort = new AbortController();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  // No high-water mark: whatever the provider has not read yet is the backlog, counted in bytes.
  const body = new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController;
      streamController.enqueue(fileHead);
    },
  }, { highWaterMark: 0, size: (chunk: Uint8Array) => chunk.byteLength });
  let ended = false;
  let stopped = false;
  /** The response that came before the end of the file, if any: it does not answer this recording. */
  let early: Response | null = null;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    try { controller.error(new Error('Recording was not finished.')); } catch { /* the request already closed the body */ }
    requestAbort.abort();
  };
  if (options.signal.aborted) stop();
  else options.signal.addEventListener('abort', stop, { once: true });

  const responded = fetch(options.url, {
    method: 'POST',
    headers: { ...options.headers, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    body,
    duplex: 'half',
    signal: requestAbort.signal,
  } as RequestInit);
  responded.then((response) => {
    if (ended || stopped) return;
    early = response;
    stop();
  }, stop);

  return {
    write(bytes) {
      if (ended || stopped) return false;
      if (-(controller.desiredSize ?? 0) + bytes.byteLength > LIVE_BACKLOG_LIMIT_BYTES) {
        stop();
        return false;
      }
      try {
        controller.enqueue(bytes.slice());
      } catch {
        // The request dropped the body (connection lost): nothing more can be sent on it.
        stop();
        return false;
      }
      return true;
    },
    async finish() {
      if (ended) throw new TranscriptionFailure('network', options.unreachable);
      ended = true;
      // An answer that came before the end is reported as the provider's refusal, even though the body was stopped.
      const earlyResponse = early as Response | null;
      if (earlyResponse) {
        const status = earlyResponse.status;
        throw status >= 400
          ? failureForHttpStatus(status)
          : new TranscriptionFailure('malformed-response', 'The transcription provider answered before the recording ended.', status);
      }
      if (stopped) throw new TranscriptionFailure('network', options.unreachable);
      try {
        controller.enqueue(closing);
        controller.close();
      } catch {
        stop();
        throw new TranscriptionFailure('network', options.unreachable);
      }
      let response: Response;
      try {
        response = await responded;
      } catch {
        throw new TranscriptionFailure('network', options.unreachable);
      }
      return options.read(response);
    },
    abort: stop,
  };
}

export class TranscriptionFailure extends Error {
  constructor(
    public readonly category: TranscriptionFailureCategory,
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'TranscriptionFailure';
  }
}

/** The endpoint, text parts and headers of an OpenAI-style transcription request; the file part is added by the caller. */
function openAiLikeRequest(
  recognition: RecognitionSettings,
  endpoint: string,
  model: string | undefined,
  auth: 'none' | 'bearer' | 'header',
  apiKey: string | null | undefined,
  headerName: string | undefined,
  contract: 'openai' | 'nvidia-nim' | 'whisper-cpp',
): { endpoint: string; fields: MultipartField[]; headers: Record<string, string> } {
  const { language, task, dictionary, removeFillerWords } = recognition;

  const effectiveEndpoint = contract !== 'whisper-cpp' && task === 'translate' && !endpoint.endsWith('/audio/translations')
    ? endpoint.replace(/\/audio\/transcriptions$/, '/audio/translations')
    : endpoint;

  const fields: MultipartField[] = [];
  if (model) {
    fields.push(['model', model]);
  }

  fields.push(['response_format', 'json']);

  if (contract === 'whisper-cpp') {
    fields.push(['temperature', '0.2']);
    fields.push(['translate', task === 'translate' ? 'true' : 'false']);
    if (language && language !== 'auto') fields.push(['language', language]);
  } else if (task === 'translate') {
    if (contract === 'nvidia-nim') {
      if (language && language !== 'auto') fields.push(['language', language]);
      fields.push(['target_language', 'en-US']);
    } else {
      fields.push(['language', 'en']);
    }
  } else if (language && language !== 'auto') {
    fields.push(['language', language]);
  }

  let promptText = '';
  if (dictionary && dictionary.length > 0) {
    promptText += `Glossary: ${dictionary.join(', ')}. `;
  }
  if (removeFillerWords) {
    promptText += 'The following is a clear, formal transcript without any stutters, repetitions, or filler words like um and ah.';
  }
  if (promptText) {
    fields.push(['prompt', promptText.trim()]);
  }

  const headers: Record<string, string> = {};
  if (auth === 'bearer' && apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  } else if (auth === 'header' && apiKey && headerName) {
    headers[headerName] = apiKey;
  }
  return { endpoint: effectiveEndpoint, fields, headers };
}

/** The text of an OpenAI-style answer, with filler words removed when asked. */
async function readOpenAiLikeText(response: Response, removeFillerWords: boolean): Promise<string> {
  if (!response.ok) {
    throw failureForHttpStatus(response.status);
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new TranscriptionFailure(
      'malformed-response',
      'The transcription provider returned an invalid response.',
    );
  }

  const rawText = typeof data === 'object' && data !== null && 'text' in data
    ? (data as { text?: unknown }).text
    : undefined;

  if (typeof rawText !== 'string') {
    throw new TranscriptionFailure(
      'malformed-response',
      'The transcription provider returned an invalid response.',
    );
  }

  let text = rawText.trim();

  if (removeFillerWords) {
    text = cleanFillerWords(text);
  }

  return text;
}

export async function transcribeOpenAiLike(
  upload: AudioUpload,
  recognition: RecognitionSettings,
  endpoint: string,
  model: string | undefined,
  auth: 'none' | 'bearer' | 'header',
  apiKey: string | null | undefined,
  headerName: string | undefined,
  contract: 'openai' | 'nvidia-nim' | 'whisper-cpp' = 'openai',
  signal?: AbortSignal,
): Promise<string> {
  const request = openAiLikeRequest(recognition, endpoint, model, auth, apiKey, headerName, contract);
  let response: Response;
  try {
    response = await postMultipart(request.endpoint, request.headers, request.fields, upload, signal);
  } catch {
    throw new TranscriptionFailure(
      'network',
      'Could not reach the transcription provider. Check the endpoint and network connection.',
    );
  }
  return readOpenAiLikeText(response, recognition.removeFillerWords);
}

/** An OpenAI-style request whose WebM file streams in while recording (see openLiveUpload). */
export function startOpenAiLikeLiveUpload(
  recognition: RecognitionSettings,
  endpoint: string,
  model: string | undefined,
  auth: 'none' | 'bearer' | 'header',
  apiKey: string | null | undefined,
  headerName: string | undefined,
  contract: 'openai' | 'nvidia-nim' | 'whisper-cpp',
  signal: AbortSignal,
): LiveAudioUpload {
  const request = openAiLikeRequest(recognition, endpoint, model, auth, apiKey, headerName, contract);
  return openLiveUpload({
    url: request.endpoint,
    headers: request.headers,
    fields: request.fields,
    fileName: 'audio.webm',
    mediaType: 'audio/webm',
    unreachable: 'Could not reach the transcription provider. Check the endpoint and network connection.',
    read: (response) => readOpenAiLikeText(response, recognition.removeFillerWords),
    signal,
  });
}
