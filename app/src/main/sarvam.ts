import { z } from 'zod';
import type { TranscriptionConfig } from '../types/ipc';
import { getSarvamSettingsErrors, sarvamLanguageCode, sarvamRequestMode } from '@shuddhalekhan/shared/sarvam';
import {
  cleanFillerWords,
  failureForHttpStatus,
  openLiveUpload,
  postMultipart,
  recordingUpload,
  TranscriptionFailure,
  type LiveAudioUpload,
  type MultipartField,
  type RecognitionSettings,
  type Transcriber,
} from './transcription';

const responseSchema = z.object({ transcript: z.string() });
const SARVAM_URL = 'https://api.sarvam.ai/speech-to-text';

type SarvamConfig = TranscriptionConfig['providers']['sarvam'];

/** The text parts of a Sarvam request; the file part is added by the caller. */
function sarvamFields(config: SarvamConfig, recognition: RecognitionSettings, mode: string): MultipartField[] {
  const fields: MultipartField[] = [
    ['model', config.model],
    ['mode', mode],
  ];
  const language = sarvamLanguageCode(recognition.language);
  if (language && language !== 'auto') fields.push(['language_code', language]);
  if (config.model === 'saaras:v4' && recognition.dictionary.length) {
    fields.push(['keyterms', JSON.stringify([...new Set(recognition.dictionary)])]);
  }
  return fields;
}

/** The transcript of a Sarvam answer, filler words removed for a non-verbatim mode. */
async function readSarvamText(response: Response, recognition: RecognitionSettings, mode: string): Promise<string> {
  if (!response.ok) throw failureForHttpStatus(response.status, 'Sarvam');

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new TranscriptionFailure('malformed-response', 'Sarvam returned an invalid response.');
  }
  const parsed = responseSchema.safeParse(data);
  if (!parsed.success) throw new TranscriptionFailure('malformed-response', 'Sarvam returned an invalid response.');
  const text = parsed.data.transcript.trim();
  return recognition.removeFillerWords && mode !== 'verbatim' ? cleanFillerWords(text) : text;
}

export function createSarvamTranscriber(
  config: SarvamConfig,
  apiKey: string | null,
): Transcriber {
  return {
    id: 'sarvam',
    capabilities: {
      maxDurationSeconds: 30,
    },
    acceptsCompressedAudio: true,
    async transcribe({ audio, compressedAudio, recognition, signal }) {
      if (!apiKey) throw new TranscriptionFailure('authentication', 'Sarvam API key is not configured. Save one in Settings.');
      const errors = getSarvamSettingsErrors(config, recognition.language, recognition.dictionary);
      if (errors.length) throw new TranscriptionFailure('model', errors.join(' '));

      const mode = sarvamRequestMode({ mode: config.mode, task: recognition.task, script: recognition.script });
      let response: Response;
      try {
        response = await postMultipart(
          SARVAM_URL,
          { 'api-subscription-key': apiKey },
          sarvamFields(config, recognition, mode),
          recordingUpload({ audio, compressedAudio }),
          signal,
        );
      } catch {
        throw new TranscriptionFailure('network', 'Could not reach Sarvam. Check your network connection.');
      }
      return readSarvamText(response, recognition, mode);
    },
    // The same request as transcribe(), opened while recording. Settings errors or a missing key mean no live request.
    startLiveUpload({ recognition, signal }): LiveAudioUpload | null {
      if (!apiKey || getSarvamSettingsErrors(config, recognition.language, recognition.dictionary).length) return null;
      const mode = sarvamRequestMode({ mode: config.mode, task: recognition.task, script: recognition.script });
      return openLiveUpload({
        url: SARVAM_URL,
        headers: { 'api-subscription-key': apiKey },
        fields: sarvamFields(config, recognition, mode),
        fileName: 'audio.webm',
        mediaType: 'audio/webm',
        unreachable: 'Could not reach Sarvam. Check your network connection.',
        read: (response) => readSarvamText(response, recognition, mode),
        signal,
      });
    },
  };
}
