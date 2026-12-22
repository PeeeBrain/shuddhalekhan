import { useState } from 'react';
import { Alert } from 'react-native';
import {
  Button, HStack, Image, Label, LabeledContent, Link, NavigationLink, Picker, Section, Spacer, Text, TextField, Toggle, VStack, useNativeState,
} from '@expo/ui/swift-ui';
import {
  accessibilityAddTraits, accessibilityElement, accessibilityHidden, autocorrectionDisabled, disabled, font, foregroundStyle,
  monospacedDigit, pickerStyle, submitLabel, tag, textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import { styleLabel, vocabularySummary, type DictationPreferences, type DictationStyle, type SessionMinutes } from '../dictation-preferences';
import { isParakeetLanguage, languageBase, languageLabel } from '../languages';
import { agentCredentialsReady } from '../providers';
import type { useMobileApp } from '../useMobileApp';
import { color } from './kit';
import type { useDictation } from './useDictation';

type App = ReturnType<typeof useMobileApp>;
type Dictation = ReturnType<typeof useDictation>;
type Update = Dictation['update'];
type SFSymbol = Parameters<typeof Label>[0]['systemImage'];

const dictationStyles = [
  { value: 'polished', label: 'Polished', description: 'Removes “um” and adds punctuation.' },
  { value: 'casual', label: 'Casual', description: 'Usually drops the final period.' },
  { value: 'notes', label: 'Notes', description: 'Say “new line”, “new paragraph”, or “bullet”.' },
  { value: 'verbatim', label: 'Verbatim', description: 'Keeps filler words unless Apple Intelligence cleanup is on.' },
] satisfies { value: Exclude<DictationStyle, 'legacy'>; label: string; description: string }[];

const sessionPresets = [5, 10, 15, 30] satisfies SessionMinutes[];

// UI-side checks for friendly messages; updateDictationPreferences stays the authority.
// Native validation counts grapheme clusters and bytes before accepting an edit.
const VOCABULARY_MAX = 100;
const cleanTerm = (term: string) => term.trim().replace(/\s+/g, ' ');
const termKey = (term: string) => cleanTerm(term).normalize('NFKC').toLocaleLowerCase();

/** Why a term can't be saved, or null. `others` excludes the term being edited. */
function vocabularyProblem(term: string, others: string[]): string | null {
  const clean = cleanTerm(term);
  if (!/[\p{L}\p{N}]/u.test(clean)) return 'Enter a word or phrase.';
  if (others.some(other => termKey(other) === termKey(clean))) return `“${clean}” is already in your vocabulary.`;
  return null;
}

// --- Transcription page: what happens to Dictation text after speech recognition ---

export function DictationOutput({ dictation }: { dictation: Dictation }) {
  const { preferences, readiness, update } = dictation;
  if (!preferences) return null;
  const cleanupAvailable = readiness?.cleanup === 'available';
  const cleanupFooter = !readiness ? 'Checking Apple Intelligence…'
    : cleanupAvailable ? 'Tidies punctuation and leading filler on this iPhone.'
      : readiness.cleanupReason ? readiness.cleanupReason.replace(/\.?$/, '.') : 'Needs Apple Intelligence on iOS 26 or later.';
  return (
    <>
      <Section title="Dictation Text">
        <NavigationLink value="style">
          <LabeledContent label={<Label title="Style" systemImage="textformat" />}><Text>{styleLabel(preferences.style)}</Text></LabeledContent>
        </NavigationLink>
        <NavigationLink value="vocabulary">
          <LabeledContent label={<Label title="Vocabulary" systemImage="book" />}>
            <Text>{vocabularySummary(preferences)}</Text>
          </LabeledContent>
        </NavigationLink>
      </Section>
      <Section title="" footer={<Text>{cleanupFooter}</Text>}>
        <Toggle
          label="Clean Up with Apple Intelligence"
          isOn={preferences.cleanupEnabled}
          onIsOnChange={cleanupEnabled => { void update({ cleanupEnabled }); }}
          // Always switchable off, even if Apple Intelligence went away after it was turned on.
          modifiers={[disabled(!cleanupAvailable && !preferences.cleanupEnabled)]}
        />
      </Section>
    </>
  );
}

export function StylePicker({ preferences, update, language }: { preferences: DictationPreferences; update: Update; language: string }) {
  const footer = preferences.style === 'legacy' ? 'Original formatting. Pick a style to switch.'
    : languageBase(language) !== 'en' ? 'Choose English in Transcription settings to use Polished, Casual, or Notes.' : '';
  return (
    <Section title="" footer={footer ? <Text>{footer}</Text> : undefined}>
      <Picker
        label="Style"
        selection={preferences.style}
        onSelectionChange={value => {
          const style = dictationStyles.find(s => s.value === value)?.value;
          if (style) void update({ style });
        }}
        modifiers={[pickerStyle('inline')]}
      >
        {dictationStyles.map(style => (
          <VStack key={style.value} alignment="leading" spacing={2} modifiers={[tag(style.value)]}>
            <Text>{style.label}</Text>
            <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(color.muted)]}>{style.description}</Text>
          </VStack>
        ))}
      </Picker>
    </Section>
  );
}

export function VocabularyEditor({ preferences, update }: { preferences: DictationPreferences; update: Update }) {
  const terms = preferences.vocabulary;
  const [query, setQuery] = useState('');
  const search = useNativeState('');
  const shown = query.trim() ? terms.filter(term => termKey(term).includes(termKey(query))) : terms;
  const full = terms.length >= VOCABULARY_MAX;

  // Alert.prompt keeps add and edit in one native, VoiceOver-friendly dialog.
  const save = async (value: string | undefined, index: number | null) => {
    const others = index === null ? terms : terms.filter((_, i) => i !== index);
    const problem = vocabularyProblem(value ?? '', others);
    if (problem) return Alert.alert('Not Saved', problem);
    const term = cleanTerm(value ?? '');
    await update({ vocabulary: index === null ? [...terms, term] : terms.map((t, i) => (i === index ? term : t)) });
  };
  const add = () => Alert.prompt('Add Term', 'Up to 64 characters.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Add', isPreferred: true, onPress: value => { void save(value, null); } },
  ], 'plain-text');
  const edit = (term: string) => {
    const index = terms.indexOf(term);
    Alert.prompt('Edit Term', 'Up to 64 characters.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => { if (terms.length === 1) { setQuery(''); search.set(''); } void update({ vocabulary: terms.filter((_, i) => i !== index) }); } },
      { text: 'Save', isPreferred: true, onPress: value => { void save(value, index); } },
    ], 'plain-text', term);
  };

  return (
    <>
      <Section title="" footer={<Text>Fixes spellings on this iPhone after transcription.</Text>}>
        <Toggle label="Use Vocabulary" isOn={preferences.vocabularyEnabled} onIsOnChange={vocabularyEnabled => { void update({ vocabularyEnabled }); }} />
      </Section>
      <Section
        title="Terms"
        footer={full ? <Text>{`${VOCABULARY_MAX} is the limit. Remove a term to add another.`}</Text>
          : !preferences.vocabularyEnabled && terms.length > 0 ? <Text>Off. Your terms are kept.</Text> : undefined}
      >
        {terms.length > 0 ? (
          <TextField
            text={search}
            placeholder="Search"
            onTextChange={setQuery}
            modifiers={[autocorrectionDisabled(), textInputAutocapitalization('never'), submitLabel('search'), accessibilityAddTraits(['isSearchField'])]}
          />
        ) : null}
        {shown.map(term => <Button key={term} label={term} onPress={() => edit(term)} modifiers={[foregroundStyle(color.text)]} />)}
        {terms.length > 0 && shown.length === 0 ? <Text modifiers={[foregroundStyle(color.muted)]}>No matching terms.</Text> : null}
        <Button label="Add Term" systemImage="plus" onPress={add} modifiers={[disabled(full)]} />
      </Section>
    </>
  );
}

// --- Keyboard page: live checklist, session length, guided test ---

type Check = { title: string; status: string; state: 'ok' | 'unknown' | 'problem' };
const checkStyle = {
  ok: { icon: 'checkmark.circle.fill', tint: color.green },
  unknown: { icon: 'questionmark.circle', tint: color.ochre },
  problem: { icon: 'exclamationmark.circle.fill', tint: color.red },
} satisfies Record<Check['state'], { icon: SFSymbol; tint: string }>;

// A rich Label inside LabeledContent stretched each row hundreds of points tall on device (build 23).
// A plain HStack sizes to its text, wraps at large Dynamic Type, and reads as one VoiceOver element.
function CheckRow({ check }: { check: Check }) {
  const look = checkStyle[check.state];
  return (
    <HStack spacing={12} modifiers={[accessibilityElement('combine')]}>
      <Image systemName={look.icon} color={look.tint} modifiers={[accessibilityHidden()]} />
      <VStack alignment="leading" spacing={2}>
        <Text modifiers={[foregroundStyle(color.text)]}>{check.title}</Text>
        <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(look.tint)]}>{check.status}</Text>
      </VStack>
      <Spacer minLength={0} />
    </HStack>
  );
}

const stepIcons = ['1.circle.fill', '2.circle.fill', '3.circle.fill', '4.circle.fill', '5.circle.fill', '6.circle.fill', '7.circle.fill'] satisfies SFSymbol[];

/** Numbered native rows; each step is one tap or one thing to look for. */
function Steps({ steps }: { steps: string[] }) {
  return steps.map((step, i) => <Label key={step} title={step} systemImage={stepIcons[i]} />);
}

function modelCheck(app: App): Check {
  const base = { title: 'Speech Model' } as const;
  if (!isParakeetLanguage(app.settings.language)) return { ...base, status: `Parakeet doesn’t support ${languageLabel(app.settings.language)}`, state: 'problem' };
  const model = app.localModel;
  if (app.preparingModel && model.kind !== 'ready') return { ...base, status: 'Preparing…', state: 'unknown' };
  switch (model.kind) {
    case 'ready': return { ...base, status: 'Installed', state: 'ok' };
    case 'checking': return { ...base, status: 'Checking…', state: 'unknown' };
    case 'downloading': return { ...base, status: `Downloading ${Math.round(model.fraction * 100)}%`, state: 'unknown' };
    case 'installing': return { ...base, status: 'Preparing…', state: 'unknown' };
    case 'missing': return { ...base, status: 'Not Downloaded', state: 'problem' };
    case 'error': return { ...base, status: 'Failed', state: 'problem' };
    case 'unavailable': return { ...base, status: 'Unavailable', state: 'problem' };
  }
}

const verified = (value: 'verified' | 'unverified') => value === 'verified'
  ? { status: 'Verified', state: 'ok' } as const
  : { status: 'Not Verified', state: 'unknown' } as const;

export function ModelDownload({ retry, preparing, onPress }: { retry: boolean; preparing: boolean; onPress: () => void }) {
  return (
    <Button label={retry ? 'Retry Download' : 'Download Parakeet'} systemImage="arrow.down.circle"
      onPress={onPress} modifiers={[disabled(preparing)]} />
  );
}

export function KeyboardSetup({ app, dictation, onInstallModel }: { app: App; dictation: Dictation; onInstallModel: () => void }) {
  const { preferences, readiness, update, refresh, requestMicrophone } = dictation;
  const practice = useNativeState('');
  const session = app.keyboardSession;
  const model = modelCheck(app);
  const microphone = readiness?.microphone;
  const chatgpt = app.chatgpt.status === 'signed-in' && app.chatgpt.planUsage;
  const agentReady = app.settings.agentProvider === 'chatgpt' ? chatgpt : agentCredentialsReady(app.settings);
  const checks: Check[] = [
    { title: 'Keyboard Added', ...(readiness ? verified(readiness.keyboard) : { status: 'Checking…', state: 'unknown' }) },
    { title: 'Full Access', ...(readiness ? verified(readiness.fullAccess) : { status: 'Checking…', state: 'unknown' }) },
    {
      title: 'Microphone',
      ...(microphone === 'granted' ? { status: 'Allowed', state: 'ok' } : microphone === 'denied' ? { status: 'Denied', state: 'problem' }
        : microphone === 'undetermined' ? { status: 'Not Asked Yet', state: 'problem' } : { status: 'Checking…', state: 'unknown' }),
    },
    model,
    // Agent Mode is optional; only shown when the user turned it on.
    ...(app.settings.agentEnabled ? [{ title: 'Agent', ...(agentReady ? { status: 'Configured', state: 'ok' } : { status: 'Needs Setup', state: 'problem' }) } satisfies Check] : []),
  ];
  const canInstall = model.state === 'problem' && (app.localModel.kind === 'missing' || app.localModel.kind === 'error') && isParakeetLanguage(app.settings.language);
  const canStart = model.state === 'ok' && microphone !== 'denied' && app.phase === 'idle' && !session.starting;
  const m = Math.floor(session.remainingSeconds / 60);
  const s = String(session.remainingSeconds % 60).padStart(2, '0');
  // Missing on app builds that can't send it to the keyboard.
  const tapLearning = preferences?.adaptiveTouch !== undefined;
  const trouble = session.endedReason ? `Last session ended: ${session.endedReason.replace(/\.?$/, '.')}`
    : null;

  return (
    <>
      <Section
        title="Setup"
        footer={readiness?.keyboard === 'verified' && readiness.fullAccess === 'verified' ? undefined
          : <Text>{`Add Shuddhalekhan in Settings › General › Keyboard › Keyboards. Then open Shuddhalekhan Settings › Keyboards and turn on Allow Full Access.${readiness ? ' Then switch to it in Try It and leave the field. The checks show Verified briefly.' : ''}`}</Text>}
      >
        {checks.map(check => <CheckRow key={check.title} check={check} />)}
        {microphone === 'undetermined' ? <Button label="Allow Microphone" systemImage="mic" onPress={() => { void requestMicrophone(); }} /> : null}
        {canInstall ? <ModelDownload retry={app.localModel.kind === 'error'} preparing={app.preparingModel} onPress={onInstallModel} /> : null}
        {app.settings.agentEnabled && !agentReady ? <NavigationLink value="agent"><Text>Set Up Agent Mode</Text></NavigationLink> : null}
        <Link label="Open Shuddhalekhan Settings" destination="app-settings:" />
      </Section>

      {session.active || model.state === 'ok' ? (
        <Section title="Keyboard Session">
          {session.active ? (
            <>
              <LabeledContent label="Time Left"><Text modifiers={[monospacedDigit()]}>{session.remainingSeconds === 0 && session.busy ? 'Finishing…' : `${m}:${s}`}</Text></LabeledContent>
              <Button label="Stop Session" role="destructive" onPress={() => { void app.stopKeyboardSession(); }} />
            </>
          ) : (
            <Button
              label={session.starting ? 'Starting…' : 'Start Keyboard Session'}
              systemImage="keyboard"
              onPress={() => { app.startKeyboardSession().catch((e: unknown) => Alert.alert('Keyboard Session', e instanceof Error ? e.message : 'Could not start the session.')); }}
              modifiers={[disabled(!canStart)]}
            />
          )}
        </Section>
      ) : null}
      <Section title="Try It" footer={trouble ? <Text>{trouble}</Text> : undefined}>
        <Steps steps={[
          session.active ? 'Your keyboard session is on.'
            : !isParakeetLanguage(app.settings.language) ? 'Choose a Parakeet language in Transcription.'
              : app.localModel.kind === 'unavailable' ? 'Update Shuddhalekhan to use Parakeet.'
                : model.state === 'unknown' ? 'Wait for Parakeet, then start a keyboard session.'
                  : app.localModel.kind === 'error' ? 'Tap Retry Download above, then start a keyboard session.'
                    : model.state !== 'ok' ? 'Tap Download Parakeet above, then start a keyboard session.'
                      : microphone === 'undetermined' ? 'Tap Allow Microphone above, then start a keyboard session.'
                        : microphone === 'denied' ? 'Allow Microphone in iOS Settings, then start a keyboard session.' : 'Start a keyboard session above.',
          'Tap the field below.',
          'Hold the globe key and choose Shuddhalekhan.',
          'Tap Dictate. Speak when you hear or see “Listening”, then tap Stop and Insert (✓). Or hold Dictate and release to finish.',
        ]} />
        {/* The app stays in front while practising, so re-read the keyboard checks when the field loses focus. */}
        <TextField text={practice} placeholder="Try the keyboard here" onFocusChange={focused => { if (!focused) refresh(); }} />
      </Section>

      {preferences?.autocorrect !== undefined ? (
        <Section title="Typing" footer={<Text>{`${preferences.multilingualTyping === undefined ? '' : 'Hindi and Marathi Typing reads both in English letters, by tap and swipe, along with English. Off reads English only. '}Changes apply when you switch to Shuddhalekhan during a keyboard session with Full Access.`}</Text>}>
          <Toggle label="Autocorrect" isOn={preferences.autocorrect} onIsOnChange={autocorrect => { void update({ autocorrect }); }} />
          {preferences.multilingualTyping !== undefined ? (
            <Toggle label="Hindi and Marathi Typing" isOn={preferences.multilingualTyping} onIsOnChange={multilingualTyping => { void update({ multilingualTyping }); }} />
          ) : null}
          {tapLearning ? (
            <NavigationLink value="typing">
              <LabeledContent label="Typing Intelligence"><Text>{preferences.adaptiveTouch ? 'On' : 'Off'}</Text></LabeledContent>
            </NavigationLink>
          ) : null}
        </Section>
      ) : null}

      {preferences ? (
        <Section title="" footer={<Text>The mic stays on during a session. Only audio you record from the keyboard is transcribed.</Text>}>
          <Picker
            label="Session Length"
            selection={preferences.sessionMinutes}
            onSelectionChange={value => {
              const sessionMinutes = sessionPresets.find(preset => preset === value);
              if (sessionMinutes) void update({ sessionMinutes });
            }}
            modifiers={[pickerStyle('menu')]}
          >
            {sessionPresets.map(minutes => <Text key={minutes} modifiers={[tag(minutes)]}>{`${minutes} minutes`}</Text>)}
          </Picker>
        </Section>
      ) : null}

      <Section title="Tips">
        <Text>Slide from Dictate to change style.</Text>
        <Text>Tap ✕ to discard a recording.</Text>
        <Text>On iOS 26 or later, Dictate can work without a session. The first use may download a separate speech model over Wi‑Fi or cellular. Keep the keyboard open until it’s ready.</Text>
      </Section>
    </>
  );
}

// --- Shortcuts & Controls: help only; the system actions themselves are native ---

export function ShortcutsHelp() {
  return (
    <>
      <Section title="Control Center" footer={<Text>Requires iOS 18 or later and Parakeet. On Home, tap Stop. The text is added to your draft.</Text>}>
        <Steps steps={[
          'Swipe down from the top-right corner of the screen.',
          'Tap + at the top left.',
          'Tap Add a Control at the bottom.',
          'Search for Shuddhalekhan and tap Shuddhalekhan Dictation.',
          'Tap an empty area to finish editing.',
        ]} />
      </Section>

      <Section title="Dictate Shortcut" footer={<Text>Requires iOS 18 or later, Parakeet, microphone access, and Live Activities. If it won’t start, use Control Center or dictate in the app.</Text>}>
        <Link label="Open Shortcuts" destination="shortcuts://" />
        <Steps steps={[
          'In Shortcuts, tap the Shortcuts tab at the bottom.',
          'Under App Shortcuts, tap Shuddhalekhan.',
          'Tap Dictate. Speak when it says Recording dictation.',
          'Run Dictate again, or tap Stop on the Lock Screen or in the expanded Dynamic Island.',
          'Paste the result. If it wasn’t copied, open Shuddhalekhan and select the new text in your draft to copy it.',
        ]} />
      </Section>

      <Section title="Your Own Shortcut" footer={<Text>Action Button and Back Tap need this first.</Text>}>
        <Steps steps={[
          'In Shortcuts, tap + at the top right.',
          'Search actions for Shuddhalekhan.',
          'Tap Dictate with Shuddhalekhan.',
          'Tap the name at the top, tap Rename, and type Dictate.',
          'Tap Done.',
        ]} />
      </Section>

      <Section title="Action Button" footer={<Text>iPhone 15 Pro and later.</Text>}>
        <Steps steps={[
          'Open iOS Settings and tap Action Button.',
          'Swipe sideways to Shortcut.',
          'Tap Choose a Shortcut and tap Dictate.',
          'Press and hold the Action Button to start. Press and hold again to finish.',
        ]} />
      </Section>

      <Section title="Back Tap">
        <Steps steps={[
          'Open iOS Settings and tap Accessibility.',
          'Tap Touch, then scroll down and tap Back Tap.',
          'Tap Double Tap.',
          'Scroll to Shortcuts and tap Dictate.',
          'Double-tap the back of your iPhone to start, and again to finish.',
        ]} />
      </Section>
    </>
  );
}
