import { providerCredentialKind } from '../../shared/transcription-credential';
import {
  validateAzureSpeechSettings,
  validateCustomOpenAiSettings,
  validateGoogleCloudSpeechSettings,
  validateGoogleLocation,
  validateGoogleProject,
  validateLocalWhisperSettings,
  validateNvidiaSpeechNimSettings,
  validateOpenAiModel,
  validateWhisperLiveKitSettings,
} from '../../shared/transcription-validation';
import { isValidHttpFieldName } from '@shuddhalekhan/shared/validation';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { X } from 'lucide-react';
import { SectionHeader, SettingsCard, SettingsPanel, SettingsPanelHeader } from './ui/SectionHeader';
import { Tag, ToggleRow, SelectRow, DraftTextRow, ReadOnlyRow } from './ui/rows';
import { Disclosure } from './ui/Disclosure';
import { SetupChecklist } from './SetupChecklist';
import { WaylandInsertionPanel } from './WaylandInsertionPanel';
import { CredentialControl } from './ui/CredentialControl';
import { PROVIDER_GROUPS, PROVIDER_OPTIONS, WHISPER_LANGUAGES, isLocalProviderUrl, looksLikeRawApiKey } from './settings-model';
import type { SettingsSectionProps } from './settings-section-props';
import type {
  AppConfig,
  CredentialKind,
  DictationMode,
  DictationFormatterProfile,
  FormatterApiKeySource,
  TranscriptionProviderId,
  TranscriptionReadiness,
  ManagedLocalDevice,
  ManagedLocalModelSnapshot,
  ManagedLocalTarget,
  TranscriptionSettingsPatch,
} from '../../types/ipc';
import { useManagedLocalSnapshot } from './use-managed-local-snapshot';
import { ipcErrorMessage } from './use-settings-persistence';
import { DEFAULT_MANAGED_LOCAL, managedLocalDevice } from '../../shared/managed-local-selection';
import { LOCAL_MODEL_INFO, languageName, localModelInfo } from '../../shared/local-models';
import { LocalModelBrowser } from './LocalModelBrowser';
import {
  getDictationConfigError,
  classifyFormatterEndpoint,
} from '../../shared/dictation-runtime';
import {
  SARVAM_LANGUAGES,
  SARVAM_MODELS,
  SARVAM_MODES,
  sarvamLanguageCode,
  sarvamRequestMode,
} from '@shuddhalekhan/shared/sarvam';
import type { TranscriptScript } from '@shuddhalekhan/shared/romanize';
import { getTranscriptionDictionaryError, resolveTranscriptionFeatures } from '../../shared/transcription-features';

type TestState = 'idle' | 'checking' | 'success' | 'failed';

/**
 * A server check belongs to the endpoint it tested: editing the URL hides it,
 * and a superseded check's late answer is dropped.
 */
function useEndpointCheck(settingsIpc: Props['settingsIpc'], endpoint: string) {
  const [check, setCheck] = useState<{ endpoint: string; state: Exclude<TestState, 'idle'> } | null>(null);
  const checkEndpoint = async (tested: string) => {
    const pending = { endpoint: tested, state: 'checking' } as const;
    setCheck(pending);
    const reachable = await settingsIpc.checkTranscriptionServer().catch(() => false);
    setCheck((current) => current === pending ? { endpoint: tested, state: reachable ? 'success' : 'failed' } : current);
  };
  const testState: TestState = check?.endpoint === endpoint ? check.state : 'idle';
  return { testState, checkEndpoint };
}

const FIELD_ID_LOCAL_WHISPER_URL = 'whisper-url';
const FIELD_ID_CUSTOM_MODEL = 'custom-model';
const FIELD_ID_WHISPER_LIVE_KIT_BASE_URL = 'whisper-live-kit-base-url';
const FIELD_ID_NVIDIA_HEADER_NAME = 'nvidia-header-name';
const FIELD_ID_TASK = 'task';
const FIELD_ID_SCRIPT = 'script';
const FIELD_ID_LANGUAGE = 'language';
const FIELD_ID_FILER = 'filler-words';
const FIELD_ID_DICTIONARY = 'dictionary';
const FIELD_ID_OPENAI_BASE_URL = 'openai-base-url';
const FIELD_ID_OPENAI_MODEL = 'openai-model';
const FIELD_ID_CUSTOM_ENDPOINT = 'custom-endpoint';
const FIELD_ID_CUSTOM_HEADER_NAME = 'custom-header-name';
const FIELD_ID_AZURE_ENDPOINT = 'azure-endpoint';
const FIELD_ID_AZURE_REGION = 'azure-region';
const FIELD_ID_GOOGLE_PROJECT = 'google-project';
const FIELD_ID_GOOGLE_LOCATION = 'google-location';
const FIELD_ID_GOOGLE_MODEL = 'google-model';
const FIELD_ID_NVIDIA_ENDPOINT = 'nvidia-endpoint';
const FIELD_ID_NVIDIA_MODEL = 'nvidia-model';
const FIELD_ID_PROVIDER = 'provider';
const FIELD_ID_LOCAL_THREADS = 'managed-local-threads';
const FIELD_ID_LOCAL_MODEL = 'managed-local-model';
const FIELD_ID_LOCAL_DEVICE = 'managed-local-device';
const FIELD_ID_DICTATION_MODE = 'dictation-mode';
const FIELD_ID_FORMATTER_BASE_URL = 'formatter-base-url';
const FIELD_ID_FORMATTER_MODEL = 'formatter-model';
const FIELD_ID_FORMATTER_CONSENT = 'formatter-consent';
const FIELD_ID_FORMATTER_KEY_SOURCE = 'formatter-key-source';
const FIELD_ID_FORMATTER_KEY_ENV = 'formatter-key-env';

function ProviderSelector({
  value,
  status,
  error,
  onChange,
}: {
  value: TranscriptionProviderId;
  status: ProviderStatus;
  error?: string;
  onChange: (value: string) => void;
}) {
  const labelId = useId();
  const detailId = useId();
  const errorId = useId();
  const selected = PROVIDER_OPTIONS.find((option) => option.value === value)!;

  return (
    <div className="border-b border-border/50 py-3.5 last:border-b-0 space-y-2">
      <Label id={labelId} className="text-sm font-medium">Provider</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger
          className="w-full max-w-xl"
          aria-labelledby={labelId}
          aria-describedby={`${detailId}${error ? ` ${errorId}` : ''}`}
          aria-invalid={error ? true : undefined}
        >
          <SelectValue>{selected.label}</SelectValue>
        </SelectTrigger>
        <SelectContent className="max-w-xl">
          {PROVIDER_GROUPS.map((group) => (
            <SelectGroup key={group.label}>
              <SelectLabel>{group.label}</SelectLabel>
              {group.options.map((option) => (
                <SelectItem key={option.value} value={option.value} className="py-2">
                  <span className="flex flex-col items-start">
                    <span>{option.label}</span>
                    <span className="text-xs font-normal text-muted-foreground">{option.description}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
      <div id={detailId} className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Tag tone={status.tone}>{status.label}</Tag>
        <span>{selected.description}</span>
      </div>
      {error ? <p id={errorId} role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}

// Field checks only; credential availability is reported separately.
function providerFieldsReady(config: AppConfig, provider: TranscriptionProviderId): boolean {
  const providers = config.transcription.providers;
  switch (provider) {
    case 'managed-local':
    case 'sarvam':
      return true;
    case 'local-whisper-cpp':
      return validateLocalWhisperSettings(providers.localWhisperCpp).length === 0;
    case 'openai':
      return Boolean(providers.openai.baseUrl.trim()) && validateOpenAiModel(providers.openai.model).length === 0;
    case 'azure-speech':
      return validateAzureSpeechSettings(providers.azureSpeech).length === 0;
    case 'google-cloud-speech-v2':
      return validateGoogleCloudSpeechSettings(providers.googleCloudSpeech).length === 0;
    case 'nvidia-speech-nim':
      return validateNvidiaSpeechNimSettings(providers.nvidiaSpeechNim).length === 0;
    case 'custom-open-ai-compatible':
      return validateCustomOpenAiSettings(providers.customOpenAiCompatible).length === 0;
    case 'whisper-live-kit':
      return validateWhisperLiveKitSettings(providers.whisperLiveKit).length === 0;
  }
}

const validateHttpEndpoint = (value: string) => validateLocalWhisperSettings({ endpoint: value })[0] ?? null;
const validateModelName = (value: string) => validateOpenAiModel(value)[0] ?? null;
const validateWhisperLiveKitBaseUrl = (value: string) => validateWhisperLiveKitSettings({ baseUrl: value, auth: 'none' })[0] ?? null;

function validateHeaderName(value: string): string | null {
  if (!value.trim()) return 'Header name is required.';
  return isValidHttpFieldName(value.trim())
    ? null
    : 'Header name contains invalid characters.';
}

const PRIVACY_MESSAGES: Record<TranscriptionProviderId, string> = {
  'managed-local': 'Recorded audio stays on this device and is transcribed by Shuddhalekhan local speech recognition.',
  'local-whisper-cpp': 'Recorded audio is sent to the configured local endpoint for transcription.',
  'openai': 'Recorded audio is sent to OpenAI for transcription. Review OpenAI\'s data handling policies.',
  'sarvam': 'Recorded audio is sent to Sarvam AI for transcription. Review Sarvam\'s data handling policies.',
  'azure-speech': 'Recorded audio is sent to Microsoft Azure Speech for transcription. Review Microsoft\'s data handling policies.',
  'google-cloud-speech-v2': 'Recorded audio is sent to Google Cloud Speech-to-Text for transcription. Review Google Cloud data handling policies.',
  'nvidia-speech-nim': 'Recorded audio is sent to the configured NVIDIA Speech NIM endpoint for transcription.',
  'custom-open-ai-compatible': 'Recorded audio is sent to the configured custom endpoint for transcription.',
  'whisper-live-kit': 'Audio is sent to your WhisperLiveKit service while you dictate. If live transcription fails or can\'t finish, the full recording is sent after you stop. Testing the connection sends no audio.',
};

type SarvamConfig = AppConfig['transcription']['providers']['sarvam'];

const SARVAM_MODEL_LABELS: Record<SarvamConfig['model'], string> = {
  'saaras:v4': 'Saaras v4 (recommended)',
  'saaras:v3': 'Saaras v3',
};

const SARVAM_MODE_COPY: Record<SarvamConfig['mode'], { label: string; description: string }> = {
  transcribe: { label: 'Transcribe', description: 'Text in the spoken language\'s native script, with punctuation and numbers formatted.' },
  verbatim: { label: 'Verbatim', description: 'Word-for-word text with filler words and spoken numbers kept as said.' },
};

const SCRIPT_LABELS: Record<TranscriptScript, string> = {
  native: 'Native script',
  roman: 'Roman (Latin letters)',
  codemix: 'Code-mixed',
};

const AUTH_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'none', label: 'None' },
  { value: 'bearer', label: 'Bearer token' },
  { value: 'header', label: 'Custom header' },
];

export function TranscriptionSettings({
  config,
  persistence,
  onNavigate,
  settingsIpc,
}: SettingsSectionProps) {
  const { commitTranscription, fieldErrors } = persistence;
  const provider = config.transcription.activeProvider;
  const [transitionNotice, setTransitionNotice] = useState<string | null>(null);
  const [formatterSetupOpen, setFormatterSetupOpen] = useState(false);
  // Unsaved formatter edits; only a profile main can keep (URL + model) is saved while not Corrected.
  const [formatterDraft, setFormatterDraft] = useState<DictationFormatterProfile | null>(null);
  // WhisperLiveKit readiness is owned here so the first-run checklist can only
  // mark the streaming step done from an actual readiness result.
  const [whisperLiveKitReadiness, setWhisperLiveKitReadiness] =
    useState<TranscriptionReadiness | null>(null);
  const localSelection = config.managedLocal ?? DEFAULT_MANAGED_LOCAL;
  const local = useManagedLocalSnapshot(
    settingsIpc,
    provider === 'managed-local' ? `${localSelection.model}:${managedLocalDevice(localSelection)}` : null,
  );
  const localSnapshot = provider === 'managed-local' ? local.snapshot : null;
  const features = resolveTranscriptionFeatures(config);
  const credentialReady = useCredentialReady(providerCredentialKind(config, provider), settingsIpc);
  const status = providerStatus(config, credentialReady, localSnapshot ? localSnapshot.state.kind === 'ready' : null);
  const engineLabel = provider === 'managed-local'
    ? localModelInfo(localSelection.model)?.name ?? 'Managed Local'
    : provider === 'sarvam'
      ? SARVAM_MODEL_LABELS[config.transcription.providers.sarvam.model].replace(' (recommended)', '')
      : providerLabel(provider);

  /** Every dependent transcription change goes through main in one step; main may normalize it. */
  const transition: Transition = async (patch, fieldId) => {
    setTransitionNotice(null);
    const saved = await commitTranscription(patch, fieldId);
    if (saved) setTransitionNotice(describeNormalization({ ...config, ...patch }, saved));
    return saved;
  };
  const cleanupErrorId = useId();
  const modeErrorId = useId();
  const taskErrorId = useId();
  const scriptErrorId = useId();
  const languageErrorId = useId();

  useEffect(() => {
    if (provider !== 'whisper-live-kit') return;
    const off = settingsIpc.onTranscriptionReadinessChanged(setWhisperLiveKitReadiness);
    void settingsIpc.checkTranscriptionReadiness().then(setWhisperLiveKitReadiness).catch(() => {
      setWhisperLiveKitReadiness({
        providerId: 'whisper-live-kit',
        state: 'unavailable',
        message: 'Could not test the WhisperLiveKit connection.',
        checkedAt: new Date().toISOString(),
      });
    });
    return () => off?.();
  }, [settingsIpc, provider]);
  const dictation = config.dictation;
  const storedDictationModeError = getDictationConfigError(dictation) ?? undefined;
  const formatter = formatterDraft ?? defaultFormatterProfile(dictation);
  const correctedError = getDictationConfigError({ mode: 'corrected', formatter });

  const sarvam = config.transcription.providers.sarvam;
  const sarvamVerbatim = provider === 'sarvam'
    && sarvamRequestMode({ mode: sarvam.mode, task: config.task, script: config.script }) === 'verbatim';
  const { language: languageSupport } = features;
  const languageOptions = languageSupport.kind === 'fixed'
    ? []
    : provider === 'managed-local' && languageSupport.codes
      // Every language the local model lists, English first, not only the ones cloud Whisper names.
      ? [...features.automaticLanguageDetection ? [{ value: 'auto', label: 'Auto-detect' }] : [],
        ...[...languageSupport.codes].sort((a, b) => Number(b === 'en') - Number(a === 'en') || languageLabel(a).localeCompare(languageLabel(b)))
          .map((code) => ({ value: code, label: languageLabel(code) }))]
      : (provider === 'sarvam' ? SARVAM_LANGUAGES : WHISPER_LANGUAGES).filter((option) => option.value === 'auto'
        ? features.automaticLanguageDetection
        : languageSupport.codes?.includes(option.value) ?? true);
  // Sarvam accepts plain codes like `hi` as `hi-IN`; show the mapped option instead of a blank select.
  const languageValue = provider === 'sarvam'
    ? sarvamLanguageCode(config.language) ?? config.language
    : config.language;
  const languageError = languageSupport.kind === 'select' && !languageOptions.some((option) => option.value === languageValue)
    ? `${languageLabel(config.language)} is not supported by ${engineLabel}. Choose a supported language.`
    : undefined;
  const dictionaryError = features.dictionaryHints ? getTranscriptionDictionaryError(config) ?? undefined : undefined;
  const modeOptions = [
    { value: 'batch', label: MODE_LABELS.batch },
    { value: 'corrected', label: MODE_LABELS.corrected },
  ];
  const transcriptionStep = provider === 'whisper-live-kit'
    ? { label: 'Start WhisperLiveKit and test the connection', done: whisperLiveKitReadiness?.state === 'ready' }
    : {
      label: provider === 'managed-local'
        ? 'Install the local speech model'
        : provider === 'local-whisper-cpp' ? 'Set the whisper.cpp endpoint' : `Set up ${providerLabel(provider)}`,
      done: status.tone === 'success',
    };

  const handleProviderChange = (value: string) => {
    void transition({
      transcription: { ...config.transcription, activeProvider: value as TranscriptionProviderId },
    }, FIELD_ID_PROVIDER);
  };

  const closeFormatterSetup = () => {
    setFormatterSetupOpen(false);
    setFormatterDraft(null);
  };

  const enableCorrected = async () => {
    if (await transition({ dictation: { mode: 'corrected', formatter } }, FIELD_ID_DICTATION_MODE)) closeFormatterSetup();
  };

  const handleDictationModeChange = (value: string) => {
    const mode = value as DictationMode;
    if (mode === 'corrected') {
      // An incomplete formatter is set up in place instead of saving a broken Corrected mode.
      if (correctedError) setFormatterSetupOpen(true);
      else void enableCorrected();
      return;
    }
    closeFormatterSetup();
    void transition({ dictation: { ...dictation, mode } }, FIELD_ID_DICTATION_MODE);
  };

  /** Outside Corrected, only a profile main keeps (URL + model) is saved; anything less stays a draft. */
  const saveFormatter = async (patch: Partial<DictationFormatterProfile>, fieldId: string) => {
    const next = { ...formatter, ...patch };
    setFormatterDraft(next);
    if (dictation.mode !== 'corrected' && !(next.baseUrl.trim() && next.model.trim())) return;
    const saved = await transition({ dictation: { ...dictation, formatter: next } }, fieldId);
    if (saved || dictation.mode === 'corrected') setFormatterDraft(null);
  };

  return (
    <div className="space-y-8">
      <SectionHeader
        title="Transcription"
        description="Where your recordings are turned into text, and how that text is cleaned up."
      />
      {!config.setupChecklistDismissed ? (
        <SetupChecklist
          config={config}
          onNavigate={onNavigate}
          persistence={persistence}
          transcriptionStep={transcriptionStep}
        />
      ) : null}
      <SettingsPanel>
        <SettingsPanelHeader title="Speech engine" />
        <SettingsCard>
        {provider === 'managed-local' ? (
          <>
            <ManagedLocalSection
              config={config}
              persistence={persistence}
              settingsIpc={settingsIpc}
              local={local}
              transition={transition}
            />
            <Disclosure label="Use a different provider" className="border-b border-border/50 py-3.5 last:border-b-0">
              <ProviderSelector
                value={provider}
                status={status}
                error={fieldErrors[FIELD_ID_PROVIDER]}
                onChange={handleProviderChange}
              />
            </Disclosure>
          </>
        ) : (
          <ProviderSelector
            value={provider}
            status={status}
            error={fieldErrors[FIELD_ID_PROVIDER]}
            onChange={handleProviderChange}
          />
        )}

        {provider === 'local-whisper-cpp' ? (
          <LocalWhisperSection config={config} persistence={persistence} settingsIpc={settingsIpc} />
        ) : null}

        {provider === 'openai' ? (
          <OpenAiSection config={config} persistence={persistence} settingsIpc={settingsIpc} transition={transition} />
        ) : null}

        {provider === 'sarvam' ? (
          <SarvamSection config={config} persistence={persistence} settingsIpc={settingsIpc} transition={transition} />
        ) : null}

        {provider === 'azure-speech' ? (
          <AzureSpeechSection config={config} persistence={persistence} settingsIpc={settingsIpc} />
        ) : null}

        {provider === 'google-cloud-speech-v2' ? (
          <GoogleCloudSpeechSection config={config} persistence={persistence} settingsIpc={settingsIpc} />
        ) : null}

        {provider === 'nvidia-speech-nim' ? (
          <NvidiaSpeechNimSection config={config} persistence={persistence} settingsIpc={settingsIpc} transition={transition} />
        ) : null}

        {provider === 'custom-open-ai-compatible' ? (
          <CustomOpenAiSection config={config} persistence={persistence} settingsIpc={settingsIpc} transition={transition} />
        ) : null}

        {provider === 'whisper-live-kit' ? (
          <WhisperLiveKitSection
            config={config}
            persistence={persistence}
            settingsIpc={settingsIpc}
            readiness={whisperLiveKitReadiness}
            onReadinessChange={setWhisperLiveKitReadiness}
          />
        ) : null}
        </SettingsCard>
      </SettingsPanel>
      {transitionNotice ? (
        <p role="status" className="-mt-4 px-1 text-xs leading-5 text-muted-foreground">{transitionNotice}</p>
      ) : null}

      <SettingsPanel>
        <SettingsPanelHeader title="Output" />
        <SettingsCard>
        {features.cleanup ? (
          <ToggleRow
            title="Clean transcription"
            description="Remove filler words such as um and uh."
            checked={config.removeFillerWords}
            errorId={cleanupErrorId}
            error={fieldErrors[FIELD_ID_FILER]}
            onChange={(checked) => void transition({ removeFillerWords: checked }, FIELD_ID_FILER)}
          />
        ) : (
          <p role="note" className="border-b border-border/50 py-3.5 last:border-b-0 text-xs text-muted-foreground">
            {sarvamVerbatim
              ? 'Clean transcription is off while Sarvam verbatim mode is selected, so filler words stay exactly as spoken. Your saved choice applies to other modes.'
              : `Clean transcription is not available with ${engineLabel}. Your saved choice applies to other providers.`}
          </p>
        )}
        <SelectRow
          label="Dictation mode"
          value={dictation.mode}
          options={modeOptions}
          description={`Text is inserted once, after you stop.${features.streaming
            ? ` ${engineLabel} also shows a preview while you speak.`
            : ''}`}
          errorId={modeErrorId}
          error={storedDictationModeError ?? fieldErrors[FIELD_ID_DICTATION_MODE]}
          onChange={handleDictationModeChange}
        />
        {dictation.mode === 'corrected' || formatterSetupOpen ? (
          <CorrectedDictationFormatterSection
            formatter={formatter}
            persistence={persistence}
            settingsIpc={settingsIpc}
            onChange={(patch, fieldId) => void saveFormatter(patch, fieldId)}
          />
        ) : null}
        {dictation.mode !== 'corrected' && formatterSetupOpen ? (
          <div className="flex flex-wrap items-center gap-3 border-b border-border/50 py-3.5 last:border-b-0">
            <Button size="sm" disabled={Boolean(correctedError)} onClick={() => void enableCorrected()}>
              Turn on Corrected Dictation
            </Button>
            <Button size="sm" variant="ghost" onClick={closeFormatterSetup}>Cancel</Button>
            {correctedError ? <span className="text-xs text-muted-foreground">{correctedError}</span> : null}
          </div>
        ) : null}
        {features.translation ? (
          <SelectRow
            label="Task"
            value={config.task}
            options={[
              { value: 'transcribe', label: 'Transcribe spoken language' },
              { value: 'translate', label: 'Translate speech to English' },
            ]}
            description={provider === 'sarvam'
              ? 'Translate always returns English text and replaces the Sarvam output mode.'
              : undefined}
            errorId={taskErrorId}
            error={fieldErrors[FIELD_ID_TASK]}
            onChange={(value) => void transition({ task: value as AppConfig['task'] }, FIELD_ID_TASK)}
          />
        ) : null}
        {config.task === 'transcribe' ? (
          <SelectRow
            label="Output script"
            value={config.script}
            options={features.scripts.map((script) => ({ value: script, label: SCRIPT_LABELS[script] }))}
            description={config.script === 'codemix'
              ? 'English words in Latin letters, Indian-language words in their native script. Applies to Dictation and Agent Mode.'
              : config.script === 'roman'
                ? `Hindi and Marathi in everyday Latin spelling, such as "tu kasa aahes". ${provider === 'sarvam'
                  ? 'Sarvam writes it.' : 'Shuddhalekhan converts the text on this device.'} Applies to Dictation and Agent Mode.`
                : 'Text in the spoken language\'s own script, such as Devanagari for Hindi and Marathi.'}
            errorId={scriptErrorId}
            error={fieldErrors[FIELD_ID_SCRIPT]}
            onChange={(value) => void transition({ script: value as TranscriptScript }, FIELD_ID_SCRIPT)}
          />
        ) : null}
        {languageSupport.kind === 'fixed' ? (
          // A previous multilingual Parakeet install stays in use until its update is installed.
          localSnapshot && localSnapshot.model.languages.length > 1 ? (
            <ReadOnlyRow
              label="Spoken language"
              value="Auto-detect"
              description={`The installed model detects its supported languages automatically: ${localSnapshot.model.languages.join(', ')}.`}
            />
          ) : (
            <ReadOnlyRow
              label="Spoken language"
              value={languageLabel(languageSupport.value)}
              description={`${engineLabel} transcribes ${languageLabel(languageSupport.value)} only.`}
            />
          )
        ) : (
          <SelectRow
            label="Spoken language"
            value={languageValue}
            options={languageOptions}
            description={provider === 'sarvam'
              ? sarvam.model === 'saaras:v4'
                ? 'Sarvam supports 22 Indian languages and English, including global English accents on Saaras v4.'
                : 'Sarvam supports 22 Indian languages and Indian English.'
              : features.automaticLanguageDetection
                ? undefined
                : `${engineLabel} needs an explicit language. Shuddhalekhan does not substitute the system language.`}
            errorId={languageErrorId}
            error={fieldErrors[FIELD_ID_LANGUAGE] ?? languageError}
            onChange={(value) => void transition({ language: provider === 'sarvam' ? value.split('-')[0] : value }, FIELD_ID_LANGUAGE)}
          />
        )}
        {features.dictionaryHints ? (
          <DictionaryRow
            dictionary={config.dictionary}
            description={features.dictionaryMaxTerms !== null
              ? `Sent to ${engineLabel} as hints: up to ${features.dictionaryMaxTerms} names, brands, or technical terms. Press Enter to add.`
              : undefined}
            error={fieldErrors[FIELD_ID_DICTIONARY] ?? (dictionaryError && provider === 'managed-local'
              ? `${dictionaryError} Local vocabulary is not applied until this list is compatible. Your saved words are unchanged.`
              : dictionaryError)}
            validateAddition={(next) => getTranscriptionDictionaryError({ ...config, dictionary: next })}
            onChange={(next) => void transition({ dictionary: next }, FIELD_ID_DICTIONARY)}
          />
        ) : (
          <p role="note" className="border-b border-border/50 py-3.5 last:border-b-0 text-xs text-muted-foreground">
            {engineLabel} does not use dictionary hints
            {config.dictionary.length > 0
              ? `. Your ${config.dictionary.length} saved ${config.dictionary.length === 1 ? 'word stays' : 'words stay'} available for other providers.`
              : '.'}
          </p>
        )}
        </SettingsCard>
      </SettingsPanel>
      <WaylandInsertionPanel settingsIpc={settingsIpc} />
      <PrivacyNote provider={provider} formatter={dictation.mode === 'corrected' ? dictation.formatter : null} />
    </div>
  );
}

type Transition = (patch: TranscriptionSettingsPatch, fieldId: string) => Promise<AppConfig | null>;

const MODE_LABELS: Record<DictationMode, string> = {
  batch: 'Dictation',
  corrected: 'Corrected Dictation',
};

function providerLabel(provider: TranscriptionProviderId): string {
  return PROVIDER_OPTIONS.find((option) => option.value === provider)!.label;
}

function languageLabel(code: string): string {
  return WHISPER_LANGUAGES.find((option) => option.value === code)?.label
    ?? SARVAM_LANGUAGES.find((option) => option.value === code)?.label
    ?? languageName(code);
}

/** Explains what main changed while saving a transition, or null when it saved what was asked. */
function describeNormalization(requested: AppConfig, saved: AppConfig): string | null {
  const engine = saved.transcription.activeProvider === 'managed-local'
    ? localModelInfo(saved.managedLocal.model)?.name ?? providerLabel('managed-local')
    : providerLabel(saved.transcription.activeProvider);
  const notes: string[] = [];
  if (requested.task !== saved.task) notes.push(`Task is now Transcribe because ${engine} doesn't translate.`);
  if (requested.script !== saved.script) notes.push(`Output script is now Roman because ${engine} doesn't write code-mixed text.`);
  // hi-IN saved as hi is the same language, not a change worth a notice.
  if (requested.language.split('-')[0] !== saved.language.split('-')[0]) {
    notes.push(`Spoken language is now ${languageLabel(saved.language)} because ${engine} doesn't support ${languageLabel(requested.language)}.`);
  }
  return notes.join(' ') || null;
}

/** Re-checks when the provider's credential kind changes or the vault reports a change; null while checking. */
function useCredentialReady(kind: CredentialKind | null, settingsIpc: SettingsSectionProps['settingsIpc']): boolean | null {
  const [result, setResult] = useState<{ kind: CredentialKind; ready: boolean } | null>(null);
  useEffect(() => {
    if (!kind) return;
    let current = true;
    let revision = 0;
    const check = () => {
      const request = ++revision;
      settingsIpc.getCredentialStatus(kind)
        .then((status) => {
          if (current && request === revision) setResult({ kind, ready: status.available && status.exists });
        })
        .catch((error) => {
          console.error('Failed to check credential status:', error);
          if (current && request === revision) setResult(null);
        });
    };
    const off = settingsIpc.onCredentialChanged((credential) => {
      if (credential === kind) check();
    });
    check();
    return () => { current = false; off?.(); };
  }, [kind, settingsIpc]);
  return kind === null ? true : result?.kind === kind ? result.ready : null;
}

type ProviderStatus = { label: string; tone: 'success' | 'warning' | 'neutral' };

/** Setup badge for the active provider. "Configured" means saved settings, never live reachability. */
function providerStatus(config: AppConfig, credentialReady: boolean | null, localInstalled: boolean | null): ProviderStatus {
  const provider = config.transcription.activeProvider;
  if (provider === 'managed-local') {
    return localInstalled === null
      ? { label: 'Checking setup', tone: 'neutral' }
      : localInstalled ? { label: 'Installed', tone: 'success' } : { label: 'Download required', tone: 'warning' };
  }
  if (!providerFieldsReady(config, provider)) return { label: 'Setup required', tone: 'warning' };
  if (provider === 'google-cloud-speech-v2' && config.transcription.providers.googleCloudSpeech.credentialSource === 'adc') {
    return { label: 'Uses system credentials, not checked', tone: 'neutral' };
  }
  return credentialReady === null
    ? { label: 'Checking setup', tone: 'neutral' }
    : credentialReady ? { label: 'Configured', tone: 'success' } : { label: 'Credential required', tone: 'warning' };
}

const DEVICE_DESCRIPTIONS: Record<ManagedLocalDevice, string> = {
  auto: 'Uses the GPU once its files are installed, otherwise the CPU.',
  cpu: '',
  cuda: 'No CPU fallback. Recording fails if the GPU cannot start.',
};

type ManagedLocalArtifact = ManagedLocalModelSnapshot['catalog'][number]['cpu'];

function ManagedLocalSection({ config, persistence, settingsIpc, local, transition }: Props & {
  local: ReturnType<typeof useManagedLocalSnapshot>;
  transition: Transition;
}) {
  const selection = config.managedLocal ?? DEFAULT_MANAGED_LOCAL;
  const device = managedLocalDevice(selection);
  const { snapshot, loadError, refresh, accept } = local;
  // Models with an install, cancel or delete in flight; each model's actions are serial, models run in parallel.
  const [busyKeys, setBusyKeys] = useState<ReadonlySet<string>>(new Set());
  const busy = busyKeys.has(selection.model);
  const [error, setError] = useState('');
  // A download outlives the render that started it; its switch reads the selection as it is when it finishes.
  const latestSelection = useRef<typeof selection | null>(selection);
  useEffect(() => {
    latestSelection.current = selection;
    return () => { latestSelection.current = null; };
  }, [selection]);
  const deviceErrorId = useId();
  const [draftThreads, setDraftThreads] = useState<number | null>(null);
  const threadsId = useId();
  const threadsDescriptionId = useId();
  const threadsErrorId = useId();
  const threadsError = persistence.fieldErrors[FIELD_ID_LOCAL_THREADS];
  const threads = draftThreads ?? config.managedLocalThreads ?? snapshot?.inference.defaultThreads ?? 1;
  const saveThreads = () => {
    if (draftThreads === null) return;
    const next = draftThreads;
    setDraftThreads(null);
    if (next === (config.managedLocalThreads ?? snapshot?.inference.defaultThreads) && !threadsError) return;
    void persistence.commit('managedLocalThreads', next, FIELD_ID_LOCAL_THREADS);
  };

  const catalog = snapshot?.catalog;
  const entry = catalog?.find((item) => item.key === selection.model);
  const info = localModelInfo(selection.model);
  const modelName = info?.name ?? snapshot?.model.name ?? 'this model';
  const cpu: ManagedLocalArtifact | null = entry?.cpu ?? null;
  const gpu = entry?.cuda;
  const runtime = snapshot?.runtime;
  const showGpuFiles = device !== 'cpu' || (gpu !== undefined && gpu.state.kind !== 'missing');
  const offerAlternatives = gpu !== undefined && device === 'cuda' && (gpu.state.kind !== 'ready' || runtime?.status === 'error');

  const saveDevice = (next: ManagedLocalDevice) => void persistence.commit('managedLocal', {
    ...selection,
    devices: { ...selection.devices, [selection.model]: next },
  }, FIELD_ID_LOCAL_DEVICE);

  const setKeyBusy = (key: string, value: boolean) => setBusyKeys((current) => {
    const next = new Set(current);
    if (value) next.add(key); else next.delete(key);
    return next;
  });
  const runAction = async (target: ManagedLocalTarget, action: 'install' | 'cancel' | 'delete' | 'delete-legacy') => {
    setError('');
    if (action !== 'cancel') setKeyBusy(target.model, true);
    try {
      const next = await (action === 'install' ? settingsIpc.installManagedLocalModel(target)
        : action === 'cancel' ? settingsIpc.cancelManagedLocalModelInstall(target)
          : settingsIpc.deleteManagedLocalModel(action === 'delete-legacy' ? { ...target, legacy: true } : target));
      accept(next);
      return next;
    } catch (actionError) {
      setError(ipcErrorMessage(actionError, action === 'install' ? 'Installation failed. Retry.'
        : action === 'cancel' ? 'Could not cancel the download. Retry.' : 'Could not delete these files. Retry.'));
      void refresh();
      return null;
    } finally {
      if (action !== 'cancel') setKeyBusy(target.model, false);
    }
  };
  const switchModel = (key: string, from = selection) => void transition({ managedLocal: { ...from, model: key } }, FIELD_ID_LOCAL_MODEL);
  // Counts the user's own model choices, so a download never overrides one made while it ran, even a return to the first model.
  const modelChoices = useRef(0);
  // Downloads the user cancelled: their files may still finish for another setup, but must not take over Dictation.
  const cancelledDownloads = useRef(new Set<string>());
  const chooseModel = (key: string) => {
    modelChoices.current++;
    switchModel(key);
  };
  const cancelDownload = (key: string) => {
    cancelledDownloads.current.add(key);
    void runAction({ model: key, backend: 'cpu' }, 'cancel');
  };
  /** Downloads a model's CPU files, then switches to it unless the user chose or cancelled meanwhile, or left Settings. */
  const downloadModel = async (key: string) => {
    cancelledDownloads.current.delete(key);
    const startedWith = selection.model;
    const choices = modelChoices.current;
    const next = await runAction({ model: key, backend: 'cpu' }, 'install');
    const files = next?.catalog.find((item) => item.key === key);
    const latest = latestSelection.current;
    if (!files || files.cpu.state.kind !== 'ready' || !latest || cancelledDownloads.current.has(key)) return;
    if (modelChoices.current !== choices || latest.model !== startedWith || startedWith === key) return;
    // A saved GPU-only choice for this model would refuse to run without its GPU files; leave the working model selected.
    if (managedLocalDevice(latest, key) === 'cuda' && files.cuda && files.cuda.state.kind !== 'ready') return;
    switchModel(key, latest);
  };
  const spokenLanguage = config.language !== 'auto' && LOCAL_MODEL_INFO.some((model) => model.languages.includes(config.language))
    ? config.language : 'all';

  return (
    <div className="border-b border-border/50 py-3.5">
      <div className="space-y-0.5">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
          {info?.name ?? 'Local speech model'}
          {selection.model === DEFAULT_MANAGED_LOCAL.model ? <Tag tone="info">Recommended</Tag> : null}
        </p>
        {info ? <p className="text-xs leading-5 text-muted-foreground">{info.description}</p> : null}
        {persistence.fieldErrors[FIELD_ID_LOCAL_MODEL] ? (
          <p role="alert" className="text-xs text-destructive">{persistence.fieldErrors[FIELD_ID_LOCAL_MODEL]}</p>
        ) : null}
      </div>
      <Disclosure label={`Choose from ${LOCAL_MODEL_INFO.length} local models`} className="mt-3 border-t border-border/50 pt-3">
        <LocalModelBrowser
          entries={catalog ?? []}
          selected={selection.model}
          initialLanguage={spokenLanguage}
          busy={busyKeys}
          languageLabel={languageLabel}
          onDownload={(key) => void downloadModel(key)}
          onCancel={cancelDownload}
          onUse={chooseModel}
          onDelete={(key) => {
            const files = catalog?.find((item) => item.key === key)?.cpu;
            // A model running on a previous release's files deletes those.
            void runAction({ model: key, backend: 'cpu' }, files?.state.kind !== 'ready' && files?.legacy?.inUse ? 'delete-legacy' : 'delete');
          }}
        />
      </Disclosure>
      {!snapshot ? (
        <p className="mt-1 text-xs text-muted-foreground">{loadError ? 'Could not check local speech models.' : 'Checking status…'}</p>
      ) : null}

      {entry ? (
        <div className="mt-4 border-t border-border/50">
          {gpu ? <SelectRow
            label="Processor"
            value={device}
            options={[
              { value: 'auto', label: 'Auto' },
              { value: 'cpu', label: 'CPU' },
              { value: 'cuda', label: snapshot?.gpu?.name ?? 'NVIDIA GPU' },
            ]}
            description={[DEVICE_DESCRIPTIONS[device], device !== 'cpu' ? snapshot?.gpu?.message : ''].filter(Boolean).join(' ')}
            errorId={deviceErrorId}
            error={persistence.fieldErrors[FIELD_ID_LOCAL_DEVICE]}
            onChange={(value) => saveDevice(value as ManagedLocalDevice)}
          /> : null}
          {runtime ? <RuntimeStatus runtime={runtime} /> : null}
          {offerAlternatives ? (
            <div className="flex flex-wrap items-center gap-2 pb-3 text-xs text-muted-foreground">
              <span>
                {gpu?.state.kind !== 'ready' ? 'Install GPU files below, or switch processor.' : 'The GPU could not start.'}
              </span>
              <Button variant="secondary" size="xs" onClick={() => saveDevice('auto')}>Use Auto</Button>
              <Button variant="ghost" size="xs" onClick={() => saveDevice('cpu')}>Use CPU</Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Keyed by model so a delete question asked about one model never outlives the selection. */}
      {cpu ? (
        <div key={selection.model} className="mt-2 divide-y divide-border/50 border-t border-border/50">
          {info?.builtIn ? (
            <p className="py-3 text-xs leading-5 text-muted-foreground">
              Setup includes local punctuation and capitalization for CPU and GPU. Existing installs keep working; install any remaining files to enable it.
            </p>
          ) : null}
          <ArtifactRow
            title="CPU files"
            modelName={modelName}
            artifact={cpu}
            installLabel={cpu.legacy?.inUse ? 'Install update' : 'Install'}
            deleteLabel="Delete CPU files"
            busy={busy}
            onInstall={() => void runAction({ model: selection.model, backend: 'cpu' }, 'install')}
            onCancel={() => void runAction({ model: selection.model, backend: 'cpu' }, 'cancel')}
            // Every model except Parakeet runs one model file on CPU and GPU, so deleting it here would break the GPU setup.
            onDelete={selection.model !== 'parakeet' && gpu?.state.kind === 'ready' ? undefined
              : () => void runAction({ model: selection.model, backend: 'cpu' }, 'delete')}
          />
          {cpu.legacy ? (
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3">
              <div className="min-w-0 space-y-0.5">
                <p className="flex items-center gap-2 text-sm">
                  {cpu.legacy.name}
                  {cpu.legacy.inUse ? <Tag tone="info">In use</Tag> : null}
                </p>
                <p className="text-xs text-muted-foreground">
                  {formatMegabytes(cpu.legacy.installedBytes)} · {cpu.legacy.inUse ? 'In use until the update is installed' : 'No longer used'}
                </p>
              </div>
              <ConfirmButton disabled={busy}
                confirm={{
                  title: 'Delete the previous files?',
                  description: cpu.legacy.inUse
                    ? `Local Dictation uses these files until the update is installed, so it stops working until you install the update. Frees ${formatMegabytes(cpu.legacy.installedBytes)}.`
                    : `These files are no longer used. Frees ${formatMegabytes(cpu.legacy.installedBytes)}.`,
                  confirmLabel: 'Delete',
                }}
                onConfirm={() => void runAction({ model: selection.model, backend: 'cpu' }, 'delete-legacy')}>Delete previous files</ConfirmButton>
            </div>
          ) : null}
          {gpu && showGpuFiles ? (
            <ArtifactRow
              title="GPU files"
              modelName={modelName}
              artifact={gpu}
              optional
              installLabel="Install"
              deleteLabel="Delete GPU files"
              deleteNote={selection.model === 'parakeet' ? undefined
                : 'Every local model except Parakeet shares these GPU files, so they all lose GPU support.'}
              busy={busy}
              onInstall={() => void runAction({ model: selection.model, backend: 'cuda' }, 'install')}
              onCancel={() => void runAction({ model: selection.model, backend: 'cuda' }, 'cancel')}
              onDelete={() => void runAction({ model: selection.model, backend: 'cuda' }, 'delete')}
            />
          ) : null}
        </div>
      ) : null}
      {/* A failed artifact already shows its error in its own row. */}
      {error && cpu?.state.kind !== 'error' && gpu?.state.kind !== 'error'
        ? <p className="mt-3 text-xs text-destructive" role="alert">{error}</p> : null}
      {snapshot && device !== 'cuda' ? (
        <div className="mt-4 space-y-2 border-t border-border/50 pt-3.5">
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor={threadsId}>CPU threads</Label>
            <output htmlFor={threadsId} className="text-sm tabular-nums text-muted-foreground">{threads} of {snapshot.inference.maxThreads}</output>
          </div>
          <input
            id={threadsId}
            type="range"
            min={1}
            max={snapshot.inference.maxThreads}
            step={1}
            value={threads}
            disabled={snapshot.inference.maxThreads === 1}
            aria-valuetext={`${threads} inference ${threads === 1 ? 'thread' : 'threads'}`}
            aria-describedby={`${threadsDescriptionId}${threadsError ? ` ${threadsErrorId}` : ''}`}
            aria-invalid={threadsError ? true : undefined}
            className="w-full accent-primary focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
            onChange={(event) => setDraftThreads(Number(event.currentTarget.value))}
            onPointerUp={saveThreads}
            onKeyUp={saveThreads}
            onBlur={saveThreads}
          />
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
            <p id={threadsDescriptionId} className="max-w-md text-xs leading-5 text-muted-foreground">
              More threads finish sooner but use more battery.
            </p>
            <Button
              variant="ghost"
              size="xs"
              disabled={config.managedLocalThreads == null && draftThreads === null && !threadsError}
              onClick={() => {
                setDraftThreads(null);
                void persistence.commit('managedLocalThreads', null, FIELD_ID_LOCAL_THREADS);
              }}
            >Use default</Button>
          </div>
          {threadsError ? <p id={threadsErrorId} className="text-xs text-destructive" role="alert">{threadsError}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

function RuntimeStatus({ runtime }: { runtime: ManagedLocalModelSnapshot['runtime'] }) {
  const backend = runtime.backend === 'cuda' ? 'NVIDIA GPU' : 'CPU';
  const tag = runtime.status === 'ready'
    ? { tone: runtime.backend === 'cuda' ? 'success' as const : 'neutral' as const, label: `Running on ${backend}` }
    : runtime.status === 'loading'
      ? { tone: 'info' as const, label: 'Starting' }
      : runtime.status === 'error'
        ? { tone: 'error' as const, label: 'Could not start' }
        : { tone: 'neutral' as const, label: 'Starts with the next recording' };
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-3 text-xs" role="status">
      <Tag tone={tag.tone}>{tag.label}</Tag>
      {runtime.message ? (
        <span className={runtime.status === 'error' ? 'text-destructive' : 'text-muted-foreground'}>{runtime.message}</span>
      ) : null}
    </div>
  );
}

function ArtifactRow({ title, modelName, artifact, optional = false, installLabel, deleteLabel, deleteNote, busy, onInstall, onCancel, onDelete }: {
  deleteNote?: string;
  title: string;
  modelName: string;
  artifact: ManagedLocalArtifact;
  optional?: boolean;
  installLabel: string;
  deleteLabel: string;
  busy: boolean;
  onInstall: () => void;
  onCancel: () => void;
  /** Omit when the files cannot be deleted on their own. */
  onDelete?: () => void;
}) {
  const { state } = artifact;
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3">
      <div className="min-w-0 space-y-0.5">
        <p className="flex items-center gap-2 text-sm">
          {title}
        </p>
        {state.kind === 'ready' || state.kind === 'missing' ? (
          <p className="text-xs text-muted-foreground">
            {state.kind === 'ready' ? `${formatMegabytes(artifact.installedBytes)} installed` : `${formatMegabytes(artifact.downloadBytes)} download`}
          </p>
        ) : null}
        {state.kind === 'downloading' ? (
          <div className="w-64 max-w-full space-y-1.5 pt-1">
            <Progress value={state.totalBytes > 0 ? state.downloadedBytes / state.totalBytes * 100 : 0} label={`${title} download`} />
            <p className="text-xs" role="status">
              Downloading… {state.totalBytes > 0 ? Math.round(state.downloadedBytes / state.totalBytes * 100) : 0}%
              {' '}({formatMegabytes(state.downloadedBytes)} of {formatMegabytes(state.totalBytes)})
            </p>
          </div>
        ) : null}
        {state.kind === 'installing' ? <p className="text-xs" role="status">Verifying and installing…</p> : null}
        {state.kind === 'error' ? <p className="text-xs text-destructive" role="alert">{state.message}</p> : null}
      </div>
      {state.kind === 'ready' ? onDelete && (
        <ConfirmButton disabled={busy}
          confirm={{
            title: `${deleteLabel} for ${modelName}?`,
            description: [deleteNote, `Using ${optional ? 'the GPU' : 'this model'} again means downloading these files again.`].filter(Boolean).join(' '),
            confirmLabel: 'Delete',
          }}
          onConfirm={onDelete}>{deleteLabel}</ConfirmButton>
      ) : state.kind === 'downloading' ? (
        <Button variant="ghost" size="sm" aria-label={`Cancel ${title} download`} onClick={onCancel}><X aria-hidden /> Cancel</Button>
      ) : state.kind === 'installing' ? null : (
        <Button size="sm" variant={optional && state.kind !== 'error' ? 'secondary' : 'default'} disabled={busy} onClick={onInstall}>
          {state.kind === 'error'
            ? state.action === 'resume' ? 'Resume' : state.action === 'repair' ? 'Repair' : 'Retry'
            : installLabel}
        </Button>
      )}
    </div>
  );
}

function formatMegabytes(bytes: number): string {
  return `${Math.round(bytes / 1_000_000)} MB`;
}

interface Props {
  config: AppConfig;
  persistence: import('./use-settings-persistence').SettingsPersistence;
  settingsIpc: import('./settings-ipc').SettingsIpc;
}

function defaultFormatterProfile(dictation: AppConfig['dictation']): DictationFormatterProfile {
  return dictation.formatter ?? {
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: '',
    apiKeyEnvVar: '',
    apiKeySource: 'environment',
    processingConsent: false,
  };
}

function CorrectedDictationFormatterSection({
  formatter,
  persistence,
  settingsIpc,
  onChange,
}: {
  formatter: DictationFormatterProfile;
  persistence: import('./use-settings-persistence').SettingsPersistence;
  settingsIpc: import('./settings-ipc').SettingsIpc;
  onChange: (patch: Partial<DictationFormatterProfile>, fieldId: string) => void;
}) {
  const { fieldErrors, clearFieldError } = persistence;
  const endpointClass = classifyFormatterEndpoint(formatter.baseUrl);
  const apiKeySource = formatter.apiKeySource ?? 'environment';
  const formatterBaseUrlErrorId = useId();
  const formatterModelErrorId = useId();
  const formatterApiKeySourceErrorId = useId();
  const formatterApiKeyEnvVarErrorId = useId();
  const formatterConsentErrorId = useId();
  const apiKeyWarning = looksLikeRawApiKey(formatter.apiKeyEnvVar)
    ? 'Enter the environment variable name here, not the API key value.'
    : isLocalProviderUrl(formatter.baseUrl)
      ? 'Local formatters can leave the API key reference empty.'
      : undefined;

  return (
    <div className="border-b border-border/50 py-3.5 last:border-b-0 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm font-medium">Corrected Dictation formatter</p>
        {endpointClass === 'remote' ? <Tag tone="warning">Sends text off this device</Tag> : null}
      </div>
      <p className="text-xs text-muted-foreground">
        Corrected Dictation sends the finished transcript to this model for cleanup.
        {endpointClass === 'remote'
          ? ' A remote model needs HTTPS and your permission below before any text is sent.'
          : ' Text is sent to this address on your device.'}
      </p>
      <DraftTextRow
        label="Formatter base URL"
        value={formatter.baseUrl}
        placeholder="http://127.0.0.1:11434/v1"
        errorId={formatterBaseUrlErrorId}
        error={fieldErrors[FIELD_ID_FORMATTER_BASE_URL]}
        onCommit={(baseUrl) => onChange({ baseUrl }, FIELD_ID_FORMATTER_BASE_URL)}
        clearError={() => clearFieldError(FIELD_ID_FORMATTER_BASE_URL)}
      />
      <DraftTextRow
        label="Formatter model"
        value={formatter.model}
        placeholder="formatter"
        errorId={formatterModelErrorId}
        error={fieldErrors[FIELD_ID_FORMATTER_MODEL]}
        onCommit={(model) => onChange({ model }, FIELD_ID_FORMATTER_MODEL)}
        clearError={() => clearFieldError(FIELD_ID_FORMATTER_MODEL)}
      />
      <SelectRow
        label="Formatter API key source"
        value={apiKeySource}
        options={[
          { value: 'environment', label: 'Environment variable' },
          { value: 'stored', label: 'Saved in Shuddhalekhan' },
        ]}
        errorId={formatterApiKeySourceErrorId}
        error={fieldErrors[FIELD_ID_FORMATTER_KEY_SOURCE]}
        onChange={(value) => onChange({
          apiKeySource: value as FormatterApiKeySource,
          apiKeyEnvVar: value === 'stored' ? '' : formatter.apiKeyEnvVar,
        }, FIELD_ID_FORMATTER_KEY_SOURCE)}
      />
      {apiKeySource === 'environment' ? (
        <DraftTextRow
          label="Formatter API key environment variable"
          value={formatter.apiKeyEnvVar}
          placeholder="OPENAI_API_KEY"
          warning={apiKeyWarning}
          errorId={formatterApiKeyEnvVarErrorId}
          error={fieldErrors[FIELD_ID_FORMATTER_KEY_ENV]}
          onCommit={(apiKeyEnvVar) => onChange({ apiKeyEnvVar }, FIELD_ID_FORMATTER_KEY_ENV)}
        />
      ) : (
        <CredentialControl
          credential="dictation-formatter-api-key"
          label="Formatter API key"
          settingsIpc={settingsIpc}
        />
      )}
      <ToggleRow
        title="Allow transcript processing"
        description="Required for Corrected Dictation. Agent History does not store these transcripts."
        checked={formatter.processingConsent}
        errorId={formatterConsentErrorId}
        error={fieldErrors[FIELD_ID_FORMATTER_CONSENT]}
        onChange={(checked) => onChange({ processingConsent: checked }, FIELD_ID_FORMATTER_CONSENT)}
      />
    </div>
  );
}

function LocalWhisperSection({ config, persistence, settingsIpc }: Props) {
  const { commit, fieldErrors, clearFieldError } = persistence;
  const localEndpoint = config.transcription.providers.localWhisperCpp.endpoint;
  const [draft, setDraft] = useState(localEndpoint);
  const [validationError, setValidationError] = useState<string | null>(null);
  const { testState, checkEndpoint } = useEndpointCheck(settingsIpc, draft);
  const errorId = useId();
  const labelId = useId();
  const inputId = useId();

  const testConnection = async () => {
    const candidate = draft;
    const error = validateHttpEndpoint(candidate);
    setValidationError(error);
    if (error) return;
    if (candidate !== localEndpoint) {
      await commit('transcription', {
        ...config.transcription,
        providers: {
          ...config.transcription.providers,
          localWhisperCpp: { endpoint: candidate },
        },
      }, FIELD_ID_LOCAL_WHISPER_URL);
    }
    await checkEndpoint(candidate);
  };

  const fieldError = validationError ?? fieldErrors[FIELD_ID_LOCAL_WHISPER_URL];

  return (
    <div className="space-y-2 border-b border-border/50 py-3.5 last:border-b-0">
      <Label id={labelId} htmlFor={inputId} className="text-sm font-medium">
        Endpoint
      </Label>
      <Input
        id={inputId}
        value={draft}
        placeholder="http://localhost:8080/inference"
        onChange={(e) => {
          setDraft(e.target.value);
          setValidationError(null);
          clearFieldError(FIELD_ID_LOCAL_WHISPER_URL);
        }}
        onBlur={() => {
          if (draft === localEndpoint) return;
          const error = validateHttpEndpoint(draft);
          setValidationError(error);
          if (!error) {
            commit('transcription', {
              ...config.transcription,
              providers: {
                ...config.transcription.providers,
                localWhisperCpp: { endpoint: draft },
              },
            }, FIELD_ID_LOCAL_WHISPER_URL);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
        aria-labelledby={labelId}
        aria-invalid={fieldError ? true : undefined}
        aria-describedby={fieldError ? errorId : undefined}
      />
      {fieldError ? (
        <p id={errorId} role="alert" className="text-xs text-destructive break-words">
          {fieldError}
        </p>
      ) : null}
      <div className="flex items-center gap-3 pt-1">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={testState === 'checking' || validateHttpEndpoint(draft) !== null}
          onClick={testConnection}
        >
          {testState === 'checking' ? 'Checking…' : 'Check server'}
        </Button>
        {testState === 'success' ? (
          <Tag tone="success">Reachable</Tag>
        ) : null}
        {testState === 'failed' ? (
          <div className="flex min-w-0 items-center gap-2">
            <Tag tone="error">Unavailable</Tag>
            <span className="text-xs text-destructive">
              Could not reach endpoint. Check that the whisper.cpp server is running.
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function OpenAiSection({ config, persistence, settingsIpc, transition }: Props & { transition: Transition }) {
  const { commit, fieldErrors } = persistence;
  const openai = config.transcription.providers.openai;

  return (
    <>
      <DraftTextRow
        label="Base URL"
        value={openai.baseUrl}
        placeholder="https://api.openai.com/v1"
        description="The /audio/transcriptions endpoint is appended automatically."
        errorId={useId()}
        error={fieldErrors[FIELD_ID_OPENAI_BASE_URL]}
        validate={validateHttpEndpoint}
        onCommit={(value) => commit('transcription', {
          ...config.transcription,
          providers: { ...config.transcription.providers, openai: { ...openai, baseUrl: value } },
        }, FIELD_ID_OPENAI_BASE_URL)}
        clearError={() => persistence.clearFieldError(FIELD_ID_OPENAI_BASE_URL)}
      />
      <DraftTextRow
        label="Model"
        value={openai.model}
        placeholder="whisper-1"
        description="OpenAI Whisper model name, e.g. whisper-1."
        errorId={useId()}
        error={fieldErrors[FIELD_ID_OPENAI_MODEL]}
        validate={validateModelName}
        // The model decides translation and dictionary support, so main normalizes the change.
        onCommit={(value) => void transition({
          transcription: {
            ...config.transcription,
            providers: { ...config.transcription.providers, openai: { ...openai, model: value.trim() } },
          },
        }, FIELD_ID_OPENAI_MODEL)}
        clearError={() => persistence.clearFieldError(FIELD_ID_OPENAI_MODEL)}
      />
      <div className="border-b border-border/50 py-3.5 last:border-b-0">
        <CredentialControl
          credential="openai-api-key"
          label="OpenAI API key"
          settingsIpc={settingsIpc}
        />
      </div>
    </>
  );
}

function SarvamSection({ config, persistence, settingsIpc, transition }: Props & { transition: Transition }) {
  const { fieldErrors } = persistence;
  const sarvam = config.transcription.providers.sarvam;
  const modeErrorId = useId();
  const save = (next: SarvamConfig, field: string) => void transition({
    transcription: { ...config.transcription, providers: { ...config.transcription.providers, sarvam: next } },
  }, field);

  return (
    <>
      <SelectRow
        label="Model"
        value={sarvam.model}
        options={SARVAM_MODELS.map((model) => ({ value: model, label: SARVAM_MODEL_LABELS[model] }))}
        description={sarvam.model === 'saaras:v4'
          ? 'Latest Saaras model. Supports global English and dictionary key terms.'
          : 'Previous Saaras model. Indian English only, no dictionary key terms.'}
        errorId={useId()}
        error={fieldErrors['sarvam-model']}
        onChange={(value) => save({ ...sarvam, model: value as SarvamConfig['model'] }, 'sarvam-model')}
      />
      {config.task === 'transcribe' && config.script === 'native' ? (
        <SelectRow
          label="Output mode"
          value={sarvam.mode}
          options={SARVAM_MODES.map((mode) => ({ value: mode, label: SARVAM_MODE_COPY[mode].label }))}
          description={SARVAM_MODE_COPY[sarvam.mode].description}
          errorId={modeErrorId}
          error={fieldErrors['sarvam-mode']}
          onChange={(value) => save({ ...sarvam, mode: value as SarvamConfig['mode'] }, 'sarvam-mode')}
        />
      ) : (
        <p role="note" className="border-b border-border/50 py-3.5 last:border-b-0 text-xs text-muted-foreground">
          {config.task === 'translate'
            ? 'Task is set to translate, so Sarvam returns English text. Set Task to transcribe to choose an output mode.'
            : `Sarvam writes ${config.script === 'roman' ? 'Roman' : 'code-mixed'} text for the Output script. Set it to Native script to choose an output mode.`}
        </p>
      )}
      <div className="border-b border-border/50 py-3.5 last:border-b-0">
        <CredentialControl
          credential="sarvam-api-key"
          label="Sarvam API key"
          settingsIpc={settingsIpc}
        />
      </div>
      <p role="note" className="border-b border-border/50 py-3.5 last:border-b-0 text-xs text-muted-foreground">
        Recordings stop automatically at Sarvam's 30-second limit. Text appears once you stop; Sarvam doesn't show a preview while you speak.
      </p>
    </>
  );
}

function AzureSpeechSection({ config, persistence, settingsIpc }: Props) {
  const { commit, fieldErrors } = persistence;
  const azure = config.transcription.providers.azureSpeech;

  const validateEndpoint = (value: string) => validateAzureSpeechSettings({ endpoint: value, region: azure.region })[0] ?? null;
  const validateRegion = (value: string) => validateAzureSpeechSettings({ endpoint: azure.endpoint, region: value })[0] ?? null;

  return (
    <>
      <DraftTextRow
        label="Resource endpoint"
        value={azure.endpoint}
        placeholder="https://my-resource.cognitiveservices.azure.com"
        description="Paste the Endpoint value from your Azure Speech resource. If set, it takes precedence over region."
        errorId={useId()}
        error={fieldErrors[FIELD_ID_AZURE_ENDPOINT]}
        validate={validateEndpoint}
        onCommit={(value) => commit('transcription', {
          ...config.transcription,
          providers: {
            ...config.transcription.providers,
            azureSpeech: { ...azure, endpoint: value.trim() },
          },
        }, FIELD_ID_AZURE_ENDPOINT)}
        clearError={() => persistence.clearFieldError(FIELD_ID_AZURE_ENDPOINT)}
      />
      <DraftTextRow
        label="Region"
        value={azure.region}
        placeholder="eastus"
        description="Alternatively, enter the Azure resource region to use its regional Cognitive Services endpoint."
        errorId={useId()}
        error={fieldErrors[FIELD_ID_AZURE_REGION]}
        validate={validateRegion}
        onCommit={(value) => commit('transcription', {
          ...config.transcription,
          providers: {
            ...config.transcription.providers,
            azureSpeech: { ...azure, region: value.trim().toLowerCase() },
          },
        }, FIELD_ID_AZURE_REGION)}
        clearError={() => persistence.clearFieldError(FIELD_ID_AZURE_REGION)}
      />
      <div className="border-b border-border/50 py-3.5 last:border-b-0">
        <CredentialControl
          credential="azure-speech-key"
          label="Azure Speech key"
          settingsIpc={settingsIpc}
        />
      </div>
      <p role="note" className="border-b border-border/50 py-3.5 last:border-b-0 text-xs text-muted-foreground">
        Settings are checked locally. Shuddhalekhan does not send test audio or make a billable Azure request.
      </p>
    </>
  );
}

function GoogleCloudSpeechSection({ config, persistence, settingsIpc }: Props) {
  const { commit, fieldErrors } = persistence;
  const google = config.transcription.providers.googleCloudSpeech;
  const save = (next: typeof google, field: string) => commit('transcription', {
    ...config.transcription,
    providers: { ...config.transcription.providers, googleCloudSpeech: next },
  }, field);
  return (
    <>
      <DraftTextRow label="Project ID" value={google.project} placeholder="my-google-cloud-project"
        description="Google Cloud project that owns the Speech-to-Text request."
        errorId={useId()} error={fieldErrors[FIELD_ID_GOOGLE_PROJECT]}
        validate={validateGoogleProject}
        onCommit={(value) => save({ ...google, project: value.trim() }, FIELD_ID_GOOGLE_PROJECT)}
        clearError={() => persistence.clearFieldError(FIELD_ID_GOOGLE_PROJECT)} />
      <DraftTextRow label="Location" value={google.location} placeholder="global"
        description="Recognizer location, for example global, us, or europe-west4."
        errorId={useId()} error={fieldErrors[FIELD_ID_GOOGLE_LOCATION]}
        validate={validateGoogleLocation}
        onCommit={(value) => save({ ...google, location: value.trim() }, FIELD_ID_GOOGLE_LOCATION)}
        clearError={() => persistence.clearFieldError(FIELD_ID_GOOGLE_LOCATION)} />
      <DraftTextRow label="Model" value={google.model} placeholder="short"
        description="Google recognition model name, such as short or long."
        errorId={useId()} error={fieldErrors[FIELD_ID_GOOGLE_MODEL]} validate={validateModelName}
        onCommit={(value) => save({ ...google, model: value.trim() }, FIELD_ID_GOOGLE_MODEL)}
        clearError={() => persistence.clearFieldError(FIELD_ID_GOOGLE_MODEL)} />
      {google.credentialSource === 'service-account' ? (
        <CredentialControl credential="google-service-account" label="Service-account JSON document" settingsIpc={settingsIpc} documentImport />
      ) : (
        <p role="note" className="border-b border-border/50 py-3.5 last:border-b-0 text-xs text-muted-foreground">
          Application Default Credentials are read from GOOGLE_APPLICATION_CREDENTIALS or the gcloud ADC file.
        </p>
      )}
      <Disclosure label="Advanced" className="border-b border-border/50 py-3.5 last:border-b-0 text-sm">
        <div className="mt-3">
          <SelectRow label="Credential source" value={google.credentialSource} errorId={useId()}
            options={[{ value: 'service-account', label: 'Imported service-account document' }, { value: 'adc', label: 'Application Default Credentials' }]}
            onChange={(value) => save({ ...google, credentialSource: value as typeof google.credentialSource }, 'google-credential-source')} />
        </div>
      </Disclosure>
      <p role="note" className="border-b border-border/50 py-3.5 last:border-b-0 text-xs text-muted-foreground">
        Recordings warn at 45 seconds and stop automatically at 55 seconds for Google's short-audio limit. Setup validation makes no billable request.
      </p>
    </>
  );
}

function NvidiaSpeechNimSection({ config, persistence, settingsIpc, transition }: Props & { transition: Transition }) {
  const { commit, fieldErrors } = persistence;
  const nim = config.transcription.providers.nvidiaSpeechNim;
  const headerErrorId = useId();
  const save = (next: typeof nim, field: string) => commit('transcription', {
    ...config.transcription,
    providers: { ...config.transcription.providers, nvidiaSpeechNim: next },
  }, field);
  return (
    <>
      <DraftTextRow label="Endpoint" value={nim.endpoint} placeholder="http://localhost:9000/v1/audio/transcriptions"
        description="Complete OpenAI-compatible transcription endpoint on your NIM deployment."
        errorId={useId()} error={fieldErrors[FIELD_ID_NVIDIA_ENDPOINT]} validate={validateHttpEndpoint}
        onCommit={(value) => save({ ...nim, endpoint: value.trim() }, FIELD_ID_NVIDIA_ENDPOINT)}
        clearError={() => persistence.clearFieldError(FIELD_ID_NVIDIA_ENDPOINT)} />
      <DraftTextRow label="Model" value={nim.model} placeholder="nvidia/parakeet-ctc-1.1b-asr"
        description="Model name on your NIM server."
        errorId={useId()} error={fieldErrors[FIELD_ID_NVIDIA_MODEL]} validate={validateModelName}
        onCommit={(value) => save({ ...nim, model: value.trim() }, FIELD_ID_NVIDIA_MODEL)}
        clearError={() => persistence.clearFieldError(FIELD_ID_NVIDIA_MODEL)} />
      <SelectRow label="Authentication" value={nim.auth} options={AUTH_OPTIONS} errorId={useId()}
        onChange={(value) => save({ ...nim, auth: value as typeof nim.auth, headerName: value === 'header' ? nim.headerName : '' }, 'nvidia-auth')} />
      {nim.auth === 'bearer' ? <CredentialControl credential="nvidia-nim-bearer" label="Bearer token" settingsIpc={settingsIpc} /> : null}
      {nim.auth === 'header' ? (
        <>
          <DraftTextRow label="Header name" value={nim.headerName} placeholder="X-API-Key"
            description="Secret header used by your reverse proxy." errorId={headerErrorId} error={fieldErrors[FIELD_ID_NVIDIA_HEADER_NAME]}
            validate={(value) => isValidHttpFieldName(value.trim()) ? null : 'Header name contains invalid characters.'}
            onCommit={(value) => save({ ...nim, headerName: value.trim() }, FIELD_ID_NVIDIA_HEADER_NAME)}
            clearError={() => persistence.clearFieldError(FIELD_ID_NVIDIA_HEADER_NAME)} />
          <CredentialControl credential="nvidia-nim-header" label="Secret header value" settingsIpc={settingsIpc} />
        </>
      ) : null}
      {nim.auth === 'none' ? <CheckServerTest settingsIpc={settingsIpc} endpoint={nim.endpoint} /> : null}
      <ModelCapabilities
        subject="NIM model"
        capabilities={nim}
        onChange={(key, checked) => void transition({
          transcription: {
            ...config.transcription,
            providers: { ...config.transcription.providers, nvidiaSpeechNim: { ...nim, [key]: checked } },
          },
        }, `nvidia-${key}`)}
      />
      <p role="note" className="border-b border-border/50 py-3.5 last:border-b-0 text-xs text-muted-foreground">
        This endpoint is one you host, not an NVIDIA managed cloud service. Speech NIM typically requires a supported GPU server or WSL2 deployment.
      </p>
    </>
  );
}

type ModelCapability = 'supportsAutomaticLanguageDetection' | 'supportsTranslation' | 'supportsDictionaryHints';

/** Self-hosted endpoints declare what their model supports; the resolver treats a missing flag as supported. */
function ModelCapabilities({ subject, capabilities, onChange }: {
  subject: string;
  capabilities: Partial<Record<ModelCapability, boolean>>;
  onChange: (key: ModelCapability, checked: boolean) => void;
}) {
  const errorId = useId();
  const rows: Array<{ key: ModelCapability; title: string; description: string }> = [
    { key: 'supportsAutomaticLanguageDetection', title: 'Automatic language detection', description: `Enable only if the selected ${subject} declares support.` },
    { key: 'supportsTranslation', title: 'Translation', description: `Enable only if the selected ${subject} and endpoint support translation.` },
    { key: 'supportsDictionaryHints', title: 'Dictionary hints', description: 'Send your dictionary words to the model as hints.' },
  ];
  return (
    <Disclosure label="Advanced model capabilities" className="border-b border-border/50 py-3.5 last:border-b-0 text-sm">
      <div className="mt-2">
        {rows.map((row) => (
          <ToggleRow
            key={row.key}
            title={row.title}
            description={row.description}
            checked={capabilities[row.key] ?? true}
            errorId={`${errorId}-${row.key}`}
            onChange={(checked) => onChange(row.key, checked)}
          />
        ))}
      </div>
    </Disclosure>
  );
}

function CustomOpenAiSection({ config, persistence, settingsIpc, transition }: Props & { transition: Transition }) {
  const { commit, fieldErrors } = persistence;
  const custom = config.transcription.providers.customOpenAiCompatible;
  const endpointErrorId = useId();
  const headerNameErrorId = useId();
  const authErrorId = useId();

  const handleAuthChange = (value: string) => {
    commit('transcription', {
      ...config.transcription,
      providers: {
        ...config.transcription.providers,
        customOpenAiCompatible: { ...custom, auth: value as 'none' | 'bearer' | 'header', headerName: value !== 'header' ? '' : custom.headerName },
      },
    }, 'custom-auth');
  };

  return (
    <>
      <DraftTextRow
        label="Endpoint"
        value={custom.endpoint}
        placeholder="http://localhost:8000/v1/audio/transcriptions"
        description="Complete endpoint URL for the OpenAI-compatible API."
        errorId={endpointErrorId}
        error={fieldErrors[FIELD_ID_CUSTOM_ENDPOINT]}
        validate={validateHttpEndpoint}
        onCommit={(value) => commit('transcription', {
          ...config.transcription,
          providers: { ...config.transcription.providers, customOpenAiCompatible: { ...custom, endpoint: value } },
        }, FIELD_ID_CUSTOM_ENDPOINT)}
        clearError={() => persistence.clearFieldError(FIELD_ID_CUSTOM_ENDPOINT)}
      />
      <DraftTextRow
        label="Model"
        value={custom.model}
        placeholder="whisper-1"
        description="Model name for the OpenAI-compatible API."
        errorId={useId()}
        error={fieldErrors[FIELD_ID_CUSTOM_MODEL]}
        validate={validateModelName}
        onCommit={(value) => commit('transcription', {
          ...config.transcription,
          providers: { ...config.transcription.providers, customOpenAiCompatible: { ...custom, model: value.trim() } },
        }, FIELD_ID_CUSTOM_MODEL)}
        clearError={() => persistence.clearFieldError(FIELD_ID_CUSTOM_MODEL)}
      />
      <SelectRow
        label="Authentication"
        value={custom.auth}
        options={AUTH_OPTIONS}
        errorId={authErrorId}
        onChange={handleAuthChange}
      />
      {custom.auth === 'bearer' ? (
        <div className="border-b border-border/50 py-3.5 last:border-b-0">
          <CredentialControl
            credential="custom-open-ai-compatible-bearer"
            label="Bearer token"
            settingsIpc={settingsIpc}
          />
        </div>
      ) : null}
      {custom.auth === 'header' ? (
        <>
          <DraftTextRow
            label="Header name"
            value={custom.headerName}
            placeholder="X-API-Key"
            description="The HTTP header that carries the secret value."
            errorId={headerNameErrorId}
            error={fieldErrors[FIELD_ID_CUSTOM_HEADER_NAME]}
            validate={validateHeaderName}
            onCommit={(value) => commit('transcription', {
              ...config.transcription,
              providers: { ...config.transcription.providers, customOpenAiCompatible: { ...custom, headerName: value.trim() } },
            }, FIELD_ID_CUSTOM_HEADER_NAME)}
            clearError={() => persistence.clearFieldError(FIELD_ID_CUSTOM_HEADER_NAME)}
          />
          <div className="border-b border-border/50 py-3.5 last:border-b-0">
            <CredentialControl
              credential="custom-open-ai-compatible-header"
              label="Secret header value"
              settingsIpc={settingsIpc}
            />
          </div>
        </>
      ) : null}
      {custom.auth === 'none' ? (
        <CheckServerTest settingsIpc={settingsIpc} endpoint={custom.endpoint} />
      ) : null}
      <ModelCapabilities
        subject="model"
        capabilities={custom}
        onChange={(key, checked) => void transition({
          transcription: {
            ...config.transcription,
            providers: { ...config.transcription.providers, customOpenAiCompatible: { ...custom, [key]: checked } },
          },
        }, `custom-${key}`)}
      />
    </>
  );
}

function WhisperLiveKitSection({
  config,
  persistence,
  settingsIpc,
  readiness,
  onReadinessChange,
}: Props & {
  readiness: TranscriptionReadiness | null;
  onReadinessChange: (readiness: TranscriptionReadiness | null) => void;
}) {
  const { commit, fieldErrors } = persistence;
  const provider = config.transcription.providers.whisperLiveKit;
  const save = (next: typeof provider, field: string) => {
    onReadinessChange(null);
    return commit('transcription', {
      ...config.transcription,
      providers: { ...config.transcription.providers, whisperLiveKit: next },
    }, field);
  };

  return (
    <>
      <DraftTextRow
        label="Base URL"
        value={provider.baseUrl}
        placeholder="http://localhost:8000"
        description="The service address, including any path prefix your proxy adds."
        errorId={useId()}
        error={fieldErrors[FIELD_ID_WHISPER_LIVE_KIT_BASE_URL]}
        validate={validateWhisperLiveKitBaseUrl}
        onCommit={(value) => save({ ...provider, baseUrl: value.trim() }, FIELD_ID_WHISPER_LIVE_KIT_BASE_URL)}
        clearError={() => persistence.clearFieldError(FIELD_ID_WHISPER_LIVE_KIT_BASE_URL)}
      />
      <SelectRow
        label="Authentication"
        value={provider.auth}
        options={[
          { value: 'none', label: 'None (local service)' },
          { value: 'bearer', label: 'Bearer token' },
        ]}
        errorId={useId()}
        description="Bearer tokens are saved securely on this device and sent with WhisperLiveKit requests."
        onChange={(value) => save({ ...provider, auth: value as typeof provider.auth }, 'whisper-live-kit-auth')}
      />
      {provider.auth === 'bearer' ? (
        <CredentialControl
          credential="whisper-live-kit-bearer"
          label="Bearer token"
          settingsIpc={settingsIpc}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-3 border-b border-border/50 py-3.5 last:border-b-0">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={readiness?.state === 'checking'}
          onClick={() => void settingsIpc.checkTranscriptionReadiness().then(onReadinessChange)}
        >
          {readiness?.state === 'checking' ? 'Testing…' : 'Test connection'}
        </Button>
        {readiness ? <WhisperLiveKitReadinessTag readiness={readiness} /> : null}
      </div>
      <p role="note" className="border-b border-border/50 py-3.5 last:border-b-0 text-xs text-muted-foreground">
        WhisperLiveKit is a service you host. It shows text while you speak, then inserts the final transcript once you stop.
      </p>
    </>
  );
}

function WhisperLiveKitReadinessTag({ readiness }: { readiness: TranscriptionReadiness }) {
  if (readiness.state === 'checking') return null; // The Test connection button shows progress.
  const tone = readiness.state === 'ready'
    ? 'success'
    : readiness.state === 'degraded' ? 'warning' : 'error';
  const label = readiness.state === 'ready'
    ? 'Ready'
    : readiness.state === 'degraded' ? 'Limited' : 'Unavailable';
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Tag tone={tone}>{label}</Tag>
      <span className="text-xs text-muted-foreground">{readiness.message}</span>
    </div>
  );
}

/** Checks the saved `endpoint`; main reads it from config. */
function CheckServerTest({ settingsIpc, endpoint }: { settingsIpc: Props['settingsIpc']; endpoint: string }) {
  const labelId = useId();
  const { testState, checkEndpoint } = useEndpointCheck(settingsIpc, endpoint);
  const check = () => checkEndpoint(endpoint);

  return (
    <div className="flex items-center gap-3 border-b border-border/50 py-3.5 last:border-b-0">
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={testState === 'checking'}
        onClick={check}
        aria-describedby={testState !== 'idle' ? labelId : undefined}
      >
        {testState === 'checking' ? 'Checking…' : 'Check connectivity'}
      </Button>
      {testState === 'success' ? (
        <span id={labelId}><Tag tone="success">Reachable</Tag></span>
      ) : null}
      {testState === 'failed' ? (
        <span id={labelId} className="flex items-center gap-2">
          <Tag tone="error">Unreachable</Tag>
          <span className="text-xs text-muted-foreground">Confirm the endpoint URL and that the service is running.</span>
        </span>
      ) : null}
    </div>
  );
}

function formatterHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return 'the formatter endpoint';
  }
}

function PrivacyNote({ provider, formatter }: {
  provider: TranscriptionProviderId;
  /** The active Corrected Dictation formatter, if any. */
  formatter: DictationFormatterProfile | null;
}) {
  return (
    <p
      role="note"
      aria-label="Transcription privacy note"
      className="-mt-4 px-1 text-xs leading-5 text-muted-foreground/80"
    >
      {PRIVACY_MESSAGES[provider]}
      {formatter
        ? classifyFormatterEndpoint(formatter.baseUrl) === 'remote'
          ? ` Corrected Dictation also sends transcript text to ${formatterHost(formatter.baseUrl)} for formatting.`
          : ' Corrected Dictation formats transcript text on this device.'
        : null}
    </p>
  );
}

interface DictionaryRowProps {
  dictionary: string[];
  description?: string;
  error?: string;
  /** Rejects an addition before it is saved; removals always go through so an oversized list can shrink. */
  validateAddition: (next: string[]) => string | null;
  onChange: (next: string[]) => void;
}

function DictionaryRow({ dictionary, description, error, validateAddition, onChange }: DictionaryRowProps) {
  const [inputValue, setInputValue] = useState('');
  const [additionError, setAdditionError] = useState<string | null>(null);
  const errorId = useId();

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && inputValue.trim()) {
      e.preventDefault();
      const newWord = inputValue.trim();
      if (dictionary.includes(newWord)) {
        setInputValue('');
        return;
      }
      const next = [...dictionary, newWord];
      const rejection = validateAddition(next);
      setAdditionError(rejection);
      if (rejection) return;
      onChange(next);
      setInputValue('');
    }
  };

  const removeWord = (wordToRemove: string) => {
    setAdditionError(null);
    onChange(dictionary.filter((word) => word !== wordToRemove));
  };
  const shownError = additionError ?? error;

  return (
    <div className="space-y-3 border-b border-border/50 py-3.5 last:border-b-0">
      <div className="space-y-1">
        <Label className="text-sm font-medium">Personal dictionary</Label>
        <p className="text-xs text-muted-foreground">
          {description ?? 'Add specific names, technical terms, or acronyms to help transcription. Press Enter to add.'}
        </p>
      </div>
      <Input
        value={inputValue}
        onChange={(e) => {
          setInputValue(e.target.value);
          setAdditionError(null);
        }}
        onKeyDown={handleKeyDown}
        placeholder="Type a word and press Enter…"
        aria-label="Add dictionary word"
        aria-invalid={shownError ? true : undefined}
        aria-describedby={shownError ? errorId : undefined}
      />
      <FieldError id={errorId} error={shownError} />
      <div className="flex flex-wrap gap-2">
        {dictionary.map((word) => (
          <span
            key={word}
            className="group inline-flex items-center gap-1 rounded-md border border-border/60 bg-muted/40 py-0.5 pl-2 pr-1 text-xs font-medium text-secondary-foreground transition-colors hover:border-destructive/40 hover:text-destructive"
          >
            {word}
            <ConfirmButton
              size="icon-xs"
              className="size-5"
              aria-label={`Remove ${word}`}
              confirm={{ title: `Remove “${word}” from your dictionary?`, description: 'Transcription stops getting it as a hint until you add it again.', confirmLabel: 'Remove' }}
              onConfirm={() => removeWord(word)}
            >
              <X className="size-3" aria-hidden="true" />
            </ConfirmButton>
          </span>
        ))}
        {dictionary.length === 0 ? (
          <span className="text-xs text-muted-foreground italic px-1 py-1.5">
            No words added yet.
          </span>
        ) : null}
      </div>
    </div>
  );
}

function FieldError({ id, error }: { id: string; error?: string }) {
  if (!error) return null;
  return (
    <p id={id} role="alert" className="text-xs text-destructive break-words">
      {error}
    </p>
  );
}
