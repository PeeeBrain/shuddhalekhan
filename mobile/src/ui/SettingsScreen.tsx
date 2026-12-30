import { TRANSCRIPT_SCRIPTS, type TranscriptScript } from '@shuddhalekhan/shared/romanize';
import { useEffect, useState } from 'react';
import { Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  Button, Form, Host, LabeledContent, Label, Link, NavigationDestination, NavigationLink, NavigationStack, Picker, ProgressView,
  Section, SecureField, Text, TextField, Toggle, Toolbar, ToolbarItem, useNativeState,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, autocorrectionDisabled, disabled, foregroundStyle, keyboardType, labelStyle, lineLimit, multilineTextAlignment, navigationTitle, pickerStyle,
  scrollDismissesKeyboard, tag, textContentType, textInputAutocapitalization, tint,
} from '@expo/ui/swift-ui/modifiers';
import { SARVAM_MODELS, SARVAM_MODES } from '@shuddhalekhan/shared/sarvam';
import { AGENT_CUSTOM_INSTRUCTIONS_LIMIT } from '@shuddhalekhan/shared/agent-prompt';
import type { ChatGptModel } from '../chatgpt';
import { styleLabel, vocabularySummary } from '../dictation-preferences';
import { isParakeetLanguage, languageBase, languageLabel, normalizeLanguage, parakeetLanguages, speechLanguages } from '../languages';
import { speech } from '../native-speech';
import { localModelKey, type LocalModelState } from '../on-device';
import { agentProviders, selectAgentApiMode, selectAgentProvider, selectTranscriptionProvider, transcriptionProviders } from '../providers';
import { settingsError, type MCPServerSettings, type MobileSettings } from '../settings';
import type { useMobileApp } from '../useMobileApp';
import { DictationOutput, KeyboardSetup, ModelDownload, ShortcutsHelp, StylePicker, VocabularyEditor } from './DictationSettings';
import { color } from './kit';
import { MCPToolPolicies } from './MCPToolPolicies';
import { TypingIntelligence } from './TypingIntelligence';
import { useDictation } from './useDictation';

type App = ReturnType<typeof useMobileApp>;
type Set = <K extends keyof MobileSettings>(key: K, value: MobileSettings[K]) => void;
type Update = (update: (d: MobileSettings) => MobileSettings) => void;
type Option = { value: string; label: string };
export type SettingsPage = 'style' | 'vocabulary' | 'transcription' | 'keyboard' | 'typing' | 'agent' | 'shortcuts';

const LAN = "Use your computer’s LAN IP, not localhost.";
const USAGE_URL = 'https://chatgpt.com/settings/usage';

/** Native SwiftUI settings: one draft shared by every drill-down page, committed by Save. */
// `initialDraft` opens with unsaved changes, e.g. onboarding's Use a Speech Provider after a download set On This iPhone.
export function SettingsScreen({ app, initialPage, initialDraft, onClose }: { app: App; initialPage?: SettingsPage; initialDraft?: Partial<MobileSettings>; onClose: () => void }) {
  const [draft, setDraft] = useState(() => ({ ...app.settings, ...initialDraft }));
  const [saving, setSaving] = useState(false);
  const [path, setPath] = useState<string[]>(initialPage ? [initialPage] : []);
  const dictation = useDictation();
  const typingSettingsVisible = path.at(-1) === 'keyboard' || path.at(-1) === 'typing';
  useEffect(() => {
    if (!typingSettingsVisible) return;
    void speech?.setKeyboardTypingSettingsVisible?.(true).catch(() => {});
    return () => { void speech?.setKeyboardTypingSettingsVisible?.(false).catch(() => {}); };
  }, [typingSettingsVisible]);
  const set: Set = (key, value) => setDraft(d => ({ ...d, [key]: value }));
  const setServer = (id: string, patch: Partial<MCPServerSettings>) =>
    setDraft(d => ({ ...d, mcpServers: d.mcpServers.map(s => (s.id === id ? { ...s, ...patch } : s)) }));
  const canSave = app.phase === 'idle' && !saving;

  const save = async () => {
    setSaving(true);
    try {
      await app.saveSettings(draft);
      onClose();
    } catch (e) {
      Alert.alert('Not Saved', settingsError(e));
    } finally {
      setSaving(false);
    }
  };

  // Cancel never drops typed credentials or endpoints without asking.
  const changed = JSON.stringify(draft) !== JSON.stringify(app.settings);
  const cancel = () => {
    if (!changed) return onClose();
    Alert.alert('Discard Changes?', undefined, [
      { text: 'Keep Editing', style: 'cancel' },
      { text: 'Discard Changes', style: 'destructive', onPress: onClose },
    ]);
  };

  const toggleInsecure = (on: boolean) => {
    if (!on) return set('allowInsecureHTTP', false);
    Alert.alert(
      'Allow Unencrypted HTTP?',
      'Audio, transcripts, API keys, and tokens sent over HTTP are unencrypted. Anyone on the network can read them.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Allow HTTP', style: 'destructive', onPress: () => set('allowInsecureHTTP', true) },
      ],
    );
  };

  const addServer = () => {
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    set('mcpServers', [...draft.mcpServers, { id, name: '', endpoint: '', token: '', enabled: true }]);
    setPath(p => [...p, `mcp:${id}`]);
  };
  const removeServer = (server: MCPServerSettings) =>
    Alert.alert(`Remove ${server.name.trim() || 'This Server'}?`, 'Saving removes this server and its tool approvals.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => {
        setPath(p => p.filter(page => !page.endsWith(server.id)));
        setDraft(d => ({ ...d, mcpServers: d.mcpServers.filter(s => s.id !== server.id) }));
      } },
    ]);

  const actions = (
    <Toolbar.Content>
      {changed && path.length === 0 ? (
        <ToolbarItem placement="cancellationAction">
          <Button label="Cancel" modifiers={[labelStyle('titleOnly'), disabled(saving)]} onPress={cancel} />
        </ToolbarItem>
      ) : null}
      <ToolbarItem placement="confirmationAction">
        <Button label={changed ? saving ? 'Saving…' : 'Save' : 'Done'}
          modifiers={[labelStyle('titleOnly'), disabled(changed ? !canSave : saving)]}
          onPress={changed ? () => { void save(); } : cancel} />
      </ToolbarItem>
    </Toolbar.Content>
  );

  const transcriptionSummary = draft.transcriptionSource === 'on-device'
    ? 'On This iPhone'
    : transcriptionProviders.find(p => p.value === draft.transcriptionProvider)?.label ?? 'Speech Provider';

  return (
    <SafeAreaView edges={['bottom']} style={{ flex: 1, backgroundColor: color.page }}>
      <Host style={{ flex: 1, backgroundColor: color.page }} colorScheme="dark" useViewportSizeMeasurement>
        <NavigationStack path={path} onPathChange={setPath} modifiers={[tint(color.blue)]}>
          <Page actions={actions} title="Settings">
            <Section title="">
              <Nav value="transcription" title="Transcription" icon="waveform" detail={transcriptionSummary} />
            </Section>
            <Section title="Writing">
              <Nav value="style" title="Style" icon="textformat" detail={dictation.preferences ? styleLabel(dictation.preferences.style) : undefined} />
              <Nav value="vocabulary" title="Vocabulary" icon="book" detail={dictation.preferences ? vocabularySummary(dictation.preferences) : undefined} />
            </Section>
            <Section title="Other Apps">
              <Nav value="keyboard" title="Keyboard" icon="keyboard" detail={app.keyboardSession.active ? 'Session On' : ''} />
              <Nav value="shortcuts" title="Shortcuts & Controls" icon="bolt" />
            </Section>
            <RecordingSounds unavailable={app.keyboardSession.active || app.keyboardSession.starting || app.phase !== 'idle'} />
            <Section title="">
              <Nav value="agent" title="Agent Mode" icon="text.bubble" detail={draft.agentEnabled ? 'On' : 'Off'} />
            </Section>
            {draft.agentEnabled ? (
              <Section title="MCP Servers">
                {draft.mcpServers.map(server => (
                  <Nav key={server.id} value={`mcp:${server.id}`} title={server.name.trim() || 'Untitled Server'} icon="server.rack" detail={server.enabled ? 'On' : 'Off'} />
                ))}
                <Button label="Add Server" systemImage="plus" onPress={addServer} modifiers={[disabled(draft.mcpServers.length >= 10)]} />
              </Section>
            ) : null}
            <Section
              title="Network"
              footer={draft.allowInsecureHTTP ? <Text>Over HTTP, anyone on your network can read audio, transcripts, keys, and tokens.</Text> : undefined}
            >
              <Toggle label="Allow Unencrypted HTTP" isOn={draft.allowInsecureHTTP} onIsOnChange={toggleInsecure} />
            </Section>
          </Page>
          <NavigationDestination value="transcription">
            <Page actions={actions} title="Transcription">
              <Section title="">
                <Picker
                  label="Source"
                  selection={draft.transcriptionSource}
                  onSelectionChange={v => set('transcriptionSource', v as MobileSettings['transcriptionSource'])}
                  modifiers={[pickerStyle('segmented')]}
                >
                  <Text modifiers={[tag('endpoint')]}>Speech Provider</Text>
                  <Text modifiers={[tag('on-device')]}>On This iPhone</Text>
                </Picker>
              </Section>
              {draft.transcriptionSource === 'on-device'
                ? <OnDevice draft={draft} set={set} app={app} />
                : <RemoteTranscription draft={draft} set={set} setDraft={setDraft} />}
              <DictationOutput dictation={dictation} />
            </Page>
          </NavigationDestination>

          <NavigationDestination value="style">
            <Page actions={actions} title="Style">
              {dictation.preferences ? <StylePicker preferences={dictation.preferences} update={dictation.update} language={draft.language} /> : null}
            </Page>
          </NavigationDestination>

          <NavigationDestination value="vocabulary">
            <Page actions={actions} title="Vocabulary">
              {dictation.preferences ? <VocabularyEditor preferences={dictation.preferences} update={dictation.update} /> : null}
            </Page>
          </NavigationDestination>

          <NavigationDestination value="keyboard">
            <Page actions={actions} title="Keyboard">
              <KeyboardSetup app={app} dictation={dictation} onInstallModel={() => confirmModelInstall(app, app.settings.language)} />
            </Page>
          </NavigationDestination>

          <NavigationDestination value="typing">
            <Page actions={actions} title="Typing Intelligence">
              {dictation.preferences ? <TypingIntelligence preferences={dictation.preferences} update={dictation.update} /> : null}
            </Page>
          </NavigationDestination>

          <NavigationDestination value="shortcuts">
            <Page actions={actions} title="Shortcuts & Controls">
              <ShortcutsHelp />
            </Page>
          </NavigationDestination>

          <NavigationDestination value="agent">
            <Page actions={actions} title="Agent Mode">
              <Section title="" footer={draft.agentEnabled ? undefined : <Text>Ask questions or give commands by voice.</Text>}>
                <Toggle label="Agent Mode" isOn={draft.agentEnabled} onIsOnChange={v => set('agentEnabled', v)} />
              </Section>
              {draft.agentEnabled ? <AgentProvider draft={draft} set={set} setDraft={setDraft} app={app} /> : null}
              {draft.agentEnabled ? (
                <Section
                  title="Custom Instructions"
                  footer={AGENT_CUSTOM_INSTRUCTIONS_LIMIT - draft.customInstructions.length <= 200
                    ? <Text>{`${AGENT_CUSTOM_INSTRUCTIONS_LIMIT - draft.customInstructions.length === 1 ? '1 character' : `${AGENT_CUSTOM_INSTRUCTIONS_LIMIT - draft.customInstructions.length} characters`} left`}</Text> : undefined}
                >
                  <Field
                    label="Custom Instructions"
                    placeholder="e.g. Answer in one short paragraph."
                    value={draft.customInstructions}
                    onChange={v => set('customInstructions', v)}
                    multiline
                    prose
                    maxLength={AGENT_CUSTOM_INSTRUCTIONS_LIMIT}
                  />
                </Section>
              ) : null}
            </Page>
          </NavigationDestination>

          {draft.mcpServers.map(server => (
            <NavigationDestination key={server.id} value={`mcp:${server.id}`}>
              <Page actions={actions} title={server.name.trim() || 'MCP Server'}>
                <Section title="">
                  <Toggle label="Enabled" isOn={server.enabled} onIsOnChange={enabled => setServer(server.id, { enabled })} />
                  <Field label="Name" value={server.name} onChange={name => setServer(server.id, { name })} prose />
                </Section>
                <Section title="" footer={<Text>Use a Streamable HTTP URL. For a server on your computer, enter its local IP address. Changing the endpoint or token resets tool approvals.</Text>}>
                  <Field label="Endpoint" placeholder="http://192.168.1.20:3000/mcp" url value={server.endpoint}
                    onChange={endpoint => setServer(server.id, { endpoint, toolPolicies: {} })} />
                  <Field label="Bearer Token" placeholder="Optional" secret value={server.token}
                    onChange={token => setServer(server.id, { token, toolPolicies: {} })} />
                </Section>
                <Section title="" footer={Object.keys(server.toolPolicies ?? {}).length ? <Text>New tools ask every time.</Text> : undefined}>
                  <Nav value={`tools:${server.id}`} title="Tool Approval" detail={policySummary(server)} />
                </Section>
                <Section title="">
                  <Button label="Remove Server" role="destructive" onPress={() => removeServer(server)} />
                </Section>
              </Page>
            </NavigationDestination>
          ))}
          {draft.mcpServers.map(server => (
            <NavigationDestination key={`tools:${server.id}`} value={`tools:${server.id}`}>
              <Toolbar><MCPToolPolicies server={server} allowHTTP={draft.allowInsecureHTTP} onChange={toolPolicies => setServer(server.id, { toolPolicies })} />{actions}</Toolbar>
            </NavigationDestination>
          ))}
        </NavigationStack>
      </Host>
    </SafeAreaView>
  );
}

const policySummary = (server: MCPServerSettings) => {
  const count = Object.keys(server.toolPolicies ?? {}).length;
  return count ? `${count} Custom` : 'Ask Every Time';
};

// Set title="" on untitled sections so recycled SwiftUI views clear the previous heading.
function Page({ title, children, actions }: { actions: React.ReactNode; title: string; children: React.ReactNode }) {
  return <Toolbar><Form modifiers={[navigationTitle(title), scrollDismissesKeyboard('interactively')]}>{children}</Form>{actions}</Toolbar>;
}

// Always LabeledContent, so rows with and without a value line up.
function Nav({ value, title, icon, detail }: { value: string; title: string; icon?: Parameters<typeof Label>[0]['systemImage']; detail?: string }) {
  return (
    <NavigationLink value={value}>
      <LabeledContent label={icon ? <Label title={title} systemImage={icon} /> : <Text>{title}</Text>}>
        <Text>{detail ?? ''}</Text>
      </LabeledContent>
    </NavigationLink>
  );
}

function Choice({ label, value, options, onChange, long, labelFor = v => v }: { label: string; value: string; options: Option[]; onChange: (v: string) => void; long?: boolean; labelFor?: (v: string) => string }) {
  // A saved value missing from the list (e.g. a typed language code) stays visible and selected.
  // An empty one is a prompt, not a choice.
  const prompt = !value && !options.some(o => o.value === value);
  const list = options.some(o => o.value === value) ? options : [{ value, label: value ? labelFor(value) : `Choose ${label}` }, ...options];
  return (
    <Picker label={label} selection={value} onSelectionChange={v => onChange(String(v))} modifiers={[pickerStyle(long ? 'navigationLink' : 'menu')]}>
      {list.map(o => <Text key={o.value} modifiers={[tag(o.value), ...(prompt && !o.value ? [disabled(true)] : [])]}>{o.label}</Text>)}
    </Picker>
  );
}

// Native text state follows the draft, so provider switches that clear a key also clear the field.
function Field({ label, value, onChange, placeholder, secret, url, multiline, prose, maxLength }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string;
  secret?: boolean; url?: boolean; multiline?: boolean; prose?: boolean; maxLength?: number;
}) {
  const text = useNativeState(value);
  useEffect(() => { if (text.get() !== value) text.set(value); }, [text, value]);
  const input = [
    ...(prose ? [] : [autocorrectionDisabled(), textInputAutocapitalization('never')]),
    ...(url ? [keyboardType('url'), textContentType('URL')] : []),
  ];
  if (url) {
    return <LabeledContent label={label}>
      <TextField text={text} placeholder={placeholder ?? 'Required'} axis="vertical" onTextChange={onChange}
        modifiers={[...input, lineLimit({ min: 1, max: 4 })]} />
    </LabeledContent>;
  }
  if (multiline) {
    return <TextField text={text} placeholder={placeholder ?? label} axis="vertical" maxLength={maxLength} onTextChange={onChange}
      modifiers={[...input, lineLimit({ min: 3, max: 10 }), accessibilityLabel(label)]} />;
  }
  const Input = secret ? SecureField : TextField;
  return (
    <LabeledContent label={label}>
      <Input text={text} placeholder={placeholder ?? 'Required'} maxLength={maxLength} onTextChange={onChange}
        modifiers={[...input, multilineTextAlignment('trailing')]} />
    </LabeledContent>
  );
}

function RecordingSounds({ unavailable }: { unavailable: boolean }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    void speech?.getRecordingSounds?.().then(setEnabled).catch(() => {});
  }, []);
  if (enabled === null) return null;
  const toggle = async (value: boolean) => {
    setSaving(true);
    try {
      await speech?.setRecordingSounds?.(value);
      setEnabled(value);
    } catch {
      Alert.alert('Not Saved', 'Could not change recording sounds.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Section title="" footer={<Text>Applies immediately.</Text>}>
      <Toggle label="Recording Sounds" isOn={enabled} onIsOnChange={value => { void toggle(value); }} modifiers={[disabled(saving)]} />
      <Button label="Preview Sound" systemImage="speaker.wave.2"
        modifiers={[disabled(!enabled || saving || unavailable)]}
        onPress={() => { void speech?.previewRecordingCue?.().catch(() => {}); }} />
    </Section>
  );
}

const localLanguages = [{ value: '', label: 'Auto-Detect' }, ...parakeetLanguages];
const remoteLanguages = [{ value: '', label: 'Auto-Detect' }, ...speechLanguages];
const sarvamModes: Record<(typeof SARVAM_MODES)[number], string> = { transcribe: 'Transcribe', verbatim: 'Verbatim' };
const scriptLabels: Record<TranscriptScript, string> = { native: 'Native Script', roman: 'Roman', codemix: 'Code-Mixed' };

/** Says when a regional choice is sent as its base language, and what Roman output looks like. */
function languageFooter(provider: string, language: string, script: TranscriptScript) {
  const base = languageBase(language);
  // Sarvam sends English as en-IN whatever region was picked; its other languages have one variant each.
  const sarvamIndianEnglish = provider === 'sarvam' && base === 'en' && normalizeLanguage(language) !== 'en-IN';
  const regional = base !== normalizeLanguage(language) && !['azure-speech', 'google-cloud-speech-v2', 'nvidia-speech-nim', 'sarvam'].includes(provider);
  const notes = [
    sarvamIndianEnglish ? 'Sarvam uses English (India).' : '',
    regional ? `This provider uses ${languageLabel(base)} without a regional setting.` : '',
    script === 'roman' ? 'Hindi and Marathi in Latin letters, like “tu kasa aahes”.' : '',
  ];
  return notes.filter(Boolean).join(' ');
}
const transcriptionAuth = [{ value: 'none', label: 'None' }, { value: 'bearer', label: 'Bearer Token' }, { value: 'header', label: 'Custom Header' }];
const agentAuth = [{ value: 'none', label: 'None' }, { value: 'bearer', label: 'Bearer Token' }, { value: 'api-key', label: 'API Key Header' }];
const rejectsLevel = 'If your model rejects this level, choose Default.';
const reasoning = Object.entries({ default: 'Default', none: 'None', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra High', max: 'Max' })
  .map(([value, label]) => ({ value, label }));

// Per-provider fields: only what the selected provider's request uses.
function RemoteTranscription({ draft, set, setDraft }: { draft: MobileSettings; set: Set; setDraft: Update }) {
  const provider = draft.transcriptionProvider;
  const preset = transcriptionProviders.find(p => p.value === provider);
  const keyed = provider === 'openai' || provider === 'sarvam' || provider === 'azure-speech';
  const auth = provider === 'custom-open-ai-compatible' || provider === 'nvidia-speech-nim' ? transcriptionAuth
    : provider === 'whisper-live-kit' ? transcriptionAuth.slice(0, 2) : null;
  const usesDictionary = provider !== 'whisper-live-kit' && (provider !== 'nvidia-speech-nim' || draft.nimDictionary)
    && (provider !== 'sarvam' || draft.transcriptionModel === 'saaras:v4');
  return (
    <>
      <Section title="Connection" footer={<Text>{preset?.placeholder && provider !== 'azure-speech' ? `Full URL, including the path. ${LAN} Switching providers clears saved credentials.` : 'Switching providers clears saved credentials.'}</Text>}>
        <Choice label="Provider" value={provider} options={transcriptionProviders}
          onChange={v => setDraft(d => selectTranscriptionProvider(d, v as MobileSettings['transcriptionProvider']))} />
        {preset?.placeholder ? (
          <Field label={provider === 'azure-speech' ? 'Resource' : 'Endpoint'} url value={draft.transcriptionEndpoint}
            onChange={v => set('transcriptionEndpoint', v)} placeholder={provider === 'azure-speech' ? 'Optional' : preset.placeholder} />
        ) : null}
        {provider === 'azure-speech' ? <Field label="Region" value={draft.azureRegion} onChange={v => set('azureRegion', v)} placeholder="centralindia" /> : null}
        {provider === 'google-cloud-speech-v2' ? (
          <>
            <Field label="Project ID" value={draft.googleProject} onChange={v => set('googleProject', v)} />
            <Field label="Location" value={draft.googleLocation} onChange={v => set('googleLocation', v)} placeholder="global" />
          </>
        ) : null}
        {provider === 'sarvam' ? (
          <>
            <Choice label="Model" value={draft.transcriptionModel} options={SARVAM_MODELS.map(value => ({ value, label: value }))} onChange={v => set('transcriptionModel', v)} />
            {draft.transcriptionScript === 'native' ? (
              <Choice label="Mode" value={draft.sarvamMode} options={SARVAM_MODES.map(value => ({ value, label: sarvamModes[value] }))}
                onChange={v => set('sarvamMode', v as MobileSettings['sarvamMode'])} />
            ) : null}
          </>
        ) : provider !== 'azure-speech' && provider !== 'local-whisper-cpp' ? (
          <Field label="Model" value={draft.transcriptionModel} onChange={v => set('transcriptionModel', v)} placeholder={preset?.model || 'Optional'} />
        ) : null}
        {auth ? <Choice label="Authentication" value={draft.transcriptionAuth} options={auth} onChange={v => set('transcriptionAuth', v as MobileSettings['transcriptionAuth'])} /> : null}
        {auth && draft.transcriptionAuth === 'header' ? <Field label="Header Name" value={draft.transcriptionHeaderName} onChange={v => set('transcriptionHeaderName', v)} /> : null}
        {keyed || (auth && draft.transcriptionAuth !== 'none') ? <Field label="API Key" secret value={draft.transcriptionKey} onChange={v => set('transcriptionKey', v)} placeholder={!keyed && draft.transcriptionAuth === 'bearer' ? 'Optional' : undefined} /> : null}
      </Section>
      {provider === 'google-cloud-speech-v2' ? (
        <Section title="Service Account JSON" footer={<Text>Kept in the Keychain. The private key never leaves this iPhone.</Text>}>
          <Field label="Service Account JSON" placeholder="Paste the JSON key" value={draft.googleServiceAccount} onChange={v => set('googleServiceAccount', v)} multiline />
        </Section>
      ) : null}
      <Section title="Language" footer={languageFooter(provider, draft.language, draft.transcriptionScript) ? <Text>{languageFooter(provider, draft.language, draft.transcriptionScript)}</Text> : undefined}>
        <Choice label="Language" long value={draft.language} options={provider === 'google-cloud-speech-v2' ? speechLanguages : remoteLanguages} labelFor={languageLabel} onChange={v => set('language', v)} />
        <Choice label="Output Script" value={draft.transcriptionScript} options={TRANSCRIPT_SCRIPTS.filter(value => provider === 'sarvam' || value !== 'codemix').map(value => ({ value, label: scriptLabels[value] }))}
          onChange={v => set('transcriptionScript', v as MobileSettings['transcriptionScript'])} />
        {provider === 'nvidia-speech-nim' ? (
          <>
            <Toggle label="Allow Auto-Detect" isOn={draft.nimAutoLanguage} onIsOnChange={v => set('nimAutoLanguage', v)} />
            <Toggle label="Send Dictionary as Speech Hints" isOn={draft.nimDictionary} onIsOnChange={v => set('nimDictionary', v)} />
          </>
        ) : null}
      </Section>
      {usesDictionary ? (
        <Section title="Dictionary" footer={<Text>Sent to your speech provider as spelling hints.</Text>}>
          <Field label="Dictionary" placeholder="Shuddhalekhan, Parakeet, …" value={draft.dictionary} onChange={v => set('dictionary', v)} multiline prose />
        </Section>
      ) : null}
    </>
  );
}

function AgentProvider({ draft, set, setDraft, app }: { draft: MobileSettings; set: Set; setDraft: Update; app: App }) {
  const provider = draft.agentProvider;
  const native = provider === 'openai' || provider === 'azure-openai';
  if (provider === 'chatgpt') return <ChatGptProvider draft={draft} set={set} setDraft={setDraft} app={app} />;
  return (
    <>
      <Section title="" footer={<Text>{provider === 'openai-compatible'
        ? `Full chat completions URL. ${LAN} Switching providers clears the saved key.`
        : 'Switching providers clears the saved key.'}</Text>}>
        <Choice label="Provider" value={provider} options={agentProviders} onChange={v => setDraft(d => selectAgentProvider(d, v as MobileSettings['agentProvider']))} />
        {native ? (
          <Picker label="API" selection={draft.agentApiMode} onSelectionChange={v => setDraft(d => selectAgentApiMode(d, v as MobileSettings['agentApiMode']))} modifiers={[pickerStyle('menu')]}>
            <Text modifiers={[tag('responses')]}>Responses</Text>
            <Text modifiers={[tag('chat-completions')]}>Chat Completions</Text>
          </Picker>
        ) : null}
        <Field label="Endpoint" url value={draft.agentEndpoint} onChange={v => set('agentEndpoint', v)}
          placeholder={agentProviders.find(p => p.value === provider)?.placeholder || 'https://'} />
        <Field label={provider === 'azure-openai' ? 'Deployment' : 'Model'} value={draft.agentModel} onChange={v => set('agentModel', v)} />
        {provider === 'azure-openai' || provider === 'openai-compatible' ? (
          <Choice label="Authentication" value={draft.agentAuth} options={provider === 'azure-openai' ? agentAuth.slice(1) : agentAuth}
            onChange={v => set('agentAuth', v as MobileSettings['agentAuth'])} />
        ) : null}
        {draft.agentAuth !== 'none' ? (
          <Field label="API Key" secret value={draft.agentKey} onChange={v => set('agentKey', v)} placeholder={provider === 'openai-compatible' ? 'Optional' : undefined} />
        ) : null}
      </Section>
      <Section title="" footer={draft.agentReasoning !== 'default' ? <Text>{rejectsLevel}</Text> : undefined}>
        <Choice label="Reasoning" value={draft.agentReasoning} options={reasoning} onChange={v => set('agentReasoning', v as MobileSettings['agentReasoning'])} />
        {native ? <Toggle label="Prompt Caching" isOn={draft.agentCache} onIsOnChange={v => set('agentCache', v)} /> : null}
      </Section>
    </>
  );
}

// The account lives outside the draft: sign-in and sign-out apply immediately; only the model and effort wait for Save.
function ChatGptProvider({ draft, set, setDraft, app }: { draft: MobileSettings; set: Set; setDraft: Update; app: App }) {
  const { chatgpt } = app;
  const [models, setModels] = useState<ChatGptModel[] | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const signedIn = chatgpt.status === 'signed-in';
  useEffect(() => {
    if (!signedIn) return setModels(null);
    let live = true;
    setModelsError(null);
    app.listChatGptModels().then(list => { if (live) setModels(list); }, e => { if (live) setModelsError(settingsError(e)); });
    return () => { live = false; };
  }, [signedIn, app.listChatGptModels]);

  const signOut = () => Alert.alert('Sign Out of ChatGPT?', 'Agent Mode stops working until you sign in again.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Sign Out', style: 'destructive', onPress: () => { void app.signOutChatGpt(); } },
  ]);

  const accountFooter = chatgpt.error ?? (signedIn && !chatgpt.planUsage
    ? 'This sign-in didn’t allow plan usage. Sign out, then sign in and allow it.'
    : 'Uses your ChatGPT plan instead of an API key.');
  return (
    <>
      <Section title="" footer={<Text modifiers={chatgpt.error ? [foregroundStyle(color.red)] : undefined}>{accountFooter}</Text>}>
        <Choice label="Provider" value={draft.agentProvider} options={agentProviders} onChange={v => setDraft(d => selectAgentProvider(d, v as MobileSettings['agentProvider']))} />
        {chatgpt.status === 'loading' ? <ProgressView /> : null}
        {chatgpt.status === 'signed-out' || chatgpt.status === 'signing-in' ? (
          <Button label={chatgpt.status === 'signing-in' ? 'Signing In…' : 'Continue with ChatGPT'} onPress={() => { void app.signInChatGpt(); }}
            modifiers={[disabled(chatgpt.status === 'signing-in')]} />
        ) : null}
        {signedIn ? (
          <>
            <LabeledContent label="Account"><Text>{chatgpt.email ?? 'Signed In'}</Text></LabeledContent>
            <Link label="Manage Usage" destination={USAGE_URL} />
            <Button label="Sign Out" role="destructive" onPress={signOut} />
          </>
        ) : null}
      </Section>
      {signedIn ? (
        <Section title="" footer={modelsError ? <Text modifiers={[foregroundStyle(color.red)]}>{modelsError}</Text> : draft.agentReasoning !== 'default' ? <Text>{rejectsLevel}</Text> : undefined}>
          {models?.length
            ? <Choice label="Model" value={draft.agentModel} options={models.map(m => ({ value: m.id, label: m.label }))} onChange={v => set('agentModel', v)} />
            : models || modelsError
              ? <Field label="Model" value={draft.agentModel} onChange={v => set('agentModel', v)} />
              : <LabeledContent label="Model"><ProgressView /></LabeledContent>}
          <Choice label="Reasoning" value={draft.agentReasoning} options={reasoning} onChange={v => set('agentReasoning', v as MobileSettings['agentReasoning'])} />
        </Section>
      ) : null}
    </>
  );
}

const modelName = (language: string) => localModelKey(language) === 'english' ? 'Parakeet v2 (English)' : 'Parakeet v3 (Multilingual)';

// Downloads stay opt-in: every install path asks first.
function confirmModelInstall(app: App, language: string) {
  Alert.alert(
    'Download Parakeet?',
    `${modelName(language)} is about 500 MB. Wi‑Fi is best.`,
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Download', onPress: () => { void app.installLocalModel(normalizeLanguage(language)); } },
    ],
  );
}

// Status and install action for the Parakeet model the selected language uses. Install runs outside the Settings draft.
function OnDevice({ draft, set, app }: { draft: MobileSettings; set: Set; app: App }) {
  const english = localModelKey(draft.language) === 'english';
  const model: LocalModelState = app.localModels[english ? 'english' : 'multilingual'];
  const name = modelName(draft.language);
  const preparing = app.preparingModel;
  const confirmInstall = () => confirmModelInstall(app, draft.language);
  const languages = 'Hindi and Marathi need a speech provider.';
  const footer = draft.language && !isParakeetLanguage(draft.language) ? `Parakeet doesn’t support ${languageLabel(draft.language)}. Choose another language or use a speech provider.`
    : model.kind === 'unavailable' ? 'Needs the latest app and iOS 17 or later.'
    : model.kind === 'downloading' ? 'Keep the app open until it finishes.'
      : model.kind === 'installing' ? 'This can take a few minutes.'
        : model.kind === 'ready' ? (isParakeetLanguage(draft.language) && draft.agentEnabled ? 'Agent Mode still sends transcripts to your agent provider.' : languages)
          : model.kind === 'error' ? model.message
            : preparing ? 'Preparing…'
              : `About 500 MB. ${languages}`;

  return (
    <Section title="" footer={<Text modifiers={model.kind === 'error' ? [foregroundStyle(color.red)] : undefined}>{footer}</Text>}>
      <Choice label="Language" long value={draft.language} options={localLanguages} labelFor={languageLabel} onChange={v => set('language', v)} />
      <LabeledContent label="Model">
        <Text>{draft.language && !isParakeetLanguage(draft.language) ? 'Unsupported Language' : model.kind === 'ready' ? 'Installed' : model.kind === 'checking' ? 'Checking…' : model.kind === 'unavailable' ? 'Unavailable' : name}</Text>
      </LabeledContent>
      {model.kind === 'downloading' || model.kind === 'installing' ? (
        <ProgressView value={model.kind === 'downloading' ? model.fraction : null}>
          <Text>{model.kind === 'downloading' ? `Downloading… ${Math.round(model.fraction * 100)}%` : 'Preparing…'}</Text>
        </ProgressView>
      ) : null}
      {isParakeetLanguage(draft.language) && (model.kind === 'missing' || model.kind === 'error') ? (
        <ModelDownload retry={model.kind === 'error'} preparing={preparing} onPress={confirmInstall} />
      ) : null}
    </Section>
  );
}
