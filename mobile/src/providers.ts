import type { AgentProviderKind } from '@shuddhalekhan/shared/providers';
import type { MobileSettings } from './settings';
import { clearedSecrets } from './secret-fields';
import { transcriptionPresets, agentPresets, type TranscriptionProvider } from './provider-presets';
export { transcriptionProviders, agentProviders } from './provider-presets';

/** Switching providers clears the old credential so it is never sent to the new service. */
export function selectTranscriptionProvider(settings: MobileSettings, provider: TranscriptionProvider): MobileSettings {
  if (settings.transcriptionProvider === provider) return settings;
  const preset = transcriptionPresets[provider];
  return { ...settings, transcriptionProvider: provider, transcriptionEndpoint: preset.endpoint, transcriptionModel: preset.model,
    ...clearedSecrets('transcription'),
    transcriptionAuth: provider === 'openai' || provider === 'custom-open-ai-compatible' ? 'bearer' : 'none',
    // Only Sarvam writes code-mixed text; Shuddhalekhan romanizes other providers' Devanagari.
    transcriptionScript: settings.transcriptionScript === 'codemix' ? 'roman' : settings.transcriptionScript };
}

export function selectAgentProvider(settings: MobileSettings, provider: AgentProviderKind): MobileSettings {
  if (settings.agentProvider === provider) return settings;
  const preset = agentPresets[provider];
  return { ...settings, agentProvider: provider, agentEndpoint: preset.endpoint, agentModel: preset.model, ...clearedSecrets('agent'),
    agentAuth: provider === 'azure-openai' ? 'api-key' : provider === 'openai-compatible' || provider === 'chatgpt' ? 'none' : 'bearer',
    agentApiMode: provider === 'openai' || provider === 'azure-openai' || provider === 'chatgpt' ? 'responses' : 'chat-completions',
    agentReasoning: 'default', agentCache: false };
}

/** Keeps the endpoint pointed at the selected API: `…/chat/completions` ↔ `…/responses`. */
export function selectAgentApiMode(settings: MobileSettings, mode: MobileSettings['agentApiMode']): MobileSettings {
  if (settings.agentProvider === 'chatgpt') return settings;
  const [from, to] = mode === 'responses' ? ['/chat/completions', '/responses'] : ['/responses', '/chat/completions'];
  const endpoint = settings.agentEndpoint.replace(/\/+$/, '');
  return { ...settings, agentApiMode: mode, agentEndpoint: endpoint.endsWith(from) ? endpoint.slice(0, -from.length) + to : settings.agentEndpoint };
}

/** The full request URL. Sarvam and Google are fixed services; Azure accepts a resource endpoint or region. */
export function transcriptionEndpoint(settings: MobileSettings): string {
  if (settings.transcriptionProvider === 'sarvam') return 'https://api.sarvam.ai/speech-to-text';
  if (settings.transcriptionProvider === 'google-cloud-speech-v2') {
    const location = settings.googleLocation;
    // Non-global recognizers, including Chirp 3 in `us`/`eu`, only answer on their regional host.
    const host = location === 'global' ? 'speech.googleapis.com' : `${location}-speech.googleapis.com`;
    return `https://${host}/v2/projects/${encodeURIComponent(settings.googleProject)}/locations/${encodeURIComponent(location)}/recognizers/_:recognize`;
  }
  if (settings.transcriptionProvider === 'azure-speech') {
    const url = new URL(settings.transcriptionEndpoint || `https://${settings.azureRegion.toLowerCase()}.api.cognitive.microsoft.com`);
    const operation = '/speechtotext/transcriptions:transcribe';
    const path = url.pathname.replace(/\/+$/, '');
    if (!path.endsWith(operation)) url.pathname = `${path}${operation}`;
    url.searchParams.set('api-version', '2025-10-15');
    return url.toString();
  }
  return settings.transcriptionEndpoint;
}

export type RecordingFormat = 'wav' | 'm4a';

/**
 * Remote providers whose documented API accepts an M4A (AAC) upload. Everything else keeps the WAV it has always had.
 * A new provider fails typecheck here until someone decides.
 */
const acceptsM4A = {
  openai: true,
  sarvam: true,
  'google-cloud-speech-v2': true,
  'azure-speech': false,
  'nvidia-speech-nim': false,
  'local-whisper-cpp': false,
  'whisper-live-kit': false,
  'custom-open-ai-compatible': false,
} satisfies Record<TranscriptionProvider, boolean>;

/** Providers that refused an M4A upload. Kept in memory only, so the next app launch tries M4A again. */
const refusedM4A = new Set<TranscriptionProvider>();
export function refuseM4A(provider: TranscriptionProvider): void { refusedM4A.add(provider); }

/**
 * The container a recording is made in, chosen when recording starts. On-device transcription and self-hosted
 * servers keep WAV; OpenAI keeps M4A only on its own host, since a changed endpoint may be a server that wants WAV.
 */
export function recordingFormat(settings: MobileSettings, onDevice: boolean): RecordingFormat {
  const provider = settings.transcriptionProvider;
  if (onDevice || !acceptsM4A[provider] || refusedM4A.has(provider)) return 'wav';
  if (provider === 'openai' && hostOf(settings.transcriptionEndpoint) !== 'api.openai.com') return 'wav';
  return 'm4a';
}

function hostOf(endpoint: string): string {
  try { return new URL(endpoint).hostname; } catch { return ''; }
}

// Byte caps stay as size guards. Duration is enforced by the recorder timer for both formats, because compressed bytes no longer show it.
const standardRecordingLimits = { seconds: 300, maxBytes: 15_000_000 };
export const recordingLimits = {
  openai: standardRecordingLimits,
  // Leave two seconds for the one-second UI timer and recorder stop latency before Sarvam's hard limit.
  sarvam: { seconds: 28, maxBytes: 964_000 },
  'google-cloud-speech-v2': { seconds: 55, maxBytes: 1_900_000 },
  'azure-speech': standardRecordingLimits,
  'nvidia-speech-nim': standardRecordingLimits,
  'local-whisper-cpp': standardRecordingLimits,
  'whisper-live-kit': standardRecordingLimits,
  'custom-open-ai-compatible': standardRecordingLimits,
  'on-device': standardRecordingLimits,
} satisfies Record<TranscriptionProvider | 'on-device', typeof standardRecordingLimits>;

export function recordingLimitSeconds(settings: MobileSettings): number {
  return recordingLimits[settings.transcriptionSource === 'on-device' ? 'on-device' : settings.transcriptionProvider].seconds;
}

/** Custom servers may run without a key even when a header mode is saved. */
export function agentCredentialsReady(settings: MobileSettings): boolean {
  return settings.agentProvider === 'openai-compatible' || settings.agentAuth === 'none' || !!settings.agentKey;
}

/** Whether a remote provider has what its requests need; Settings validates the rest on save. */
export function transcriptionReady(settings: MobileSettings): boolean {
  switch (settings.transcriptionProvider) {
    case 'openai': case 'sarvam': case 'azure-speech': return settings.transcriptionKey !== '';
    case 'google-cloud-speech-v2': return settings.googleServiceAccount !== '' && settings.googleProject !== '';
    default: return settings.transcriptionEndpoint !== '';
  }
}
