import { useCallback, useEffect, useState } from 'react';
import { Alert, AppState, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Button, Circle, DisclosureGroup, HStack, LabeledContent, ProgressView, RoundedRectangle, Section, Text, TextField, Toggle, VStack, ZStack, useNativeState,
} from '@expo/ui/swift-ui';
import {
  accessibilityElement, accessibilityHidden, accessibilityLabel, font, foregroundStyle, frame, monospacedDigit, offset, opacity,
  strokeBorder,
} from '@expo/ui/swift-ui/modifiers';
import { getSpellings, getTapLearning, onTapLearning, type DictationPreferences } from '../dictation-preferences';
import {
  currentSpellings, describeChange, describeUse, fixRates, spellingsState,
  type Spellings, type SpellingsReport, type SpellingsState,
} from '../spelling-learning';
import {
  currentKeys, keyboardAutocorrect, keyDiagram, keyRows, tapLearningState,
  type TapLearningKeys, type TapLearningReport, type TapLearningState,
} from '../tap-learning';
import { color } from './kit';
import type { useDictation } from './useDictation';

type Update = ReturnType<typeof useDictation>['update'];

const clear = '#00000000';
const centreRing = strokeBorder({ content: color.ochre, style: { lineWidth: 1.5 }, shape: 'circle' });

/** The keyboard's last reports: read when the page opens or the app returns, and when the keyboard sends one. No polling. */
function useKeyboardReports() {
  const [stored, setStored] = useState<TapLearningReport | null>(null);
  const [spellings, setSpellings] = useState<SpellingsReport | null>(null);
  const read = useCallback(() => {
    void getTapLearning().then(setStored, () => {});
    void getSpellings().then(setSpellings, () => {});
  }, []);
  useEffect(() => {
    read();
    const stopReports = onTapLearning(read);
    const subscription = AppState.addEventListener('change', next => { if (next === 'active') read(); });
    return () => { stopReports(); subscription.remove(); };
  }, [read]);
  return { stored, spellings, read };
}

/** A footer only where there is something to do or a limit to know; the title says the rest. */
type Status = { title: string; footer?: string };

const syncBelow = 'Open Shuddhalekhan below with Full Access on.';
const waiting: Status = { title: 'Waiting for Keyboard', footer: syncBelow };
const temporary: Status = { title: 'Learning (Temporary)', footer: 'Forgotten when the keyboard closes. Turn on Full Access to keep it.' };

function tapStatus(state: TapLearningState, autocorrectIsOff: boolean, autocorrectPending: boolean): Status {
  if (state.kind === 'resetPending' || (state.kind === 'off' && state.resetPending)) return { title: 'Reset Pending', footer: syncBelow };
  if (state.kind === 'off') return state.pending ? waiting : { title: 'Off', footer: 'Adapts Autocorrect to where you tap.' };
  if (state.kind === 'turningOn' || autocorrectPending) return waiting;
  if (autocorrectIsOff) return { title: 'Autocorrect Off' };
  switch (state.kind) {
    case 'sessionOnly': return temporary;
    case 'learning': return { title: 'Learning' };
    case 'standingBy': return { title: 'Not in Use', footer: 'The standard keys fit your taps better, or this keyboard language isn’t supported.' };
    case 'active': return { title: 'In Use' };
  }
}

function spellingStatus(state: SpellingsState): Status {
  if (state.kind === 'resetPending' || (state.kind === 'off' && state.resetPending)) return { title: 'Erase Pending', footer: syncBelow };
  switch (state.kind) {
    case 'off': return state.pending ? waiting : { title: 'Off', footer: 'Adapts Autocorrect to how you spell.' };
    case 'turningOn': return waiting;
    case 'notInUse': return { title: 'Not in Use', footer: 'Needs the English keyboard, Autocorrect, and Hindi and Marathi Typing.' };
    case 'sessionOnly': return temporary;
    case 'active': return { title: 'In Use' };
  }
}

export function TypingIntelligence({ preferences, update }: { preferences: DictationPreferences; update: Update }) {
  const { stored, spellings: storedSpellings, read } = useKeyboardReports();
  const practice = useNativeState('');
  const state = tapLearningState(preferences, stored);
  const keys = currentKeys(state, stored);
  const { off: autocorrectIsOff, pending: autocorrectPending } = keyboardAutocorrect(state, preferences, stored);
  const spellings = spellingsState(preferences, storedSpellings);
  const learned = currentSpellings(spellings, storedSpellings);
  const taps = tapStatus(state, autocorrectIsOff, autocorrectPending);
  const words = spellingStatus(spellings);
  // Missing on app builds that can't send it to the keyboard.
  const learnsSpellings = preferences.personalSpellings !== undefined;
  const reset = () => Alert.alert(
    'Reset Tap Learning?',
    undefined,
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Reset', style: 'destructive', onPress: () => { void update({ adaptiveTouchResetAt: Date.now() / 1000 }).then(read); } },
    ],
  );
  const erase = () => Alert.alert(
    'Erase Learned Spellings?',
    undefined,
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Erase', style: 'destructive', onPress: () => { void update({ personalSpellingsResetAt: Date.now() / 1000 }).then(read); } },
    ],
  );

  return (
    <>
      <Section title="" footer={taps.footer ? <Text>{taps.footer}</Text> : undefined}>
        <Toggle label="Learn Where I Tap" isOn={preferences.adaptiveTouch ?? false} onIsOnChange={adaptiveTouch => { void update({ adaptiveTouch }); }} />
        {taps.title !== 'Off' ? <LabeledContent label="Status"><Text>{taps.title}</Text></LabeledContent> : null}
        {state.kind === 'learning' || state.kind === 'sessionOnly' ? <Progress {...state} /> : null}
      </Section>

      {learnsSpellings ? (
        <Section title="" footer={words.footer ? <Text>{words.footer}</Text> : undefined}>
          <Toggle label="Learn My Spellings" isOn={preferences.personalSpellings ?? true} onIsOnChange={personalSpellings => { void update({ personalSpellings }); }} />
          {words.title !== 'Off' ? <LabeledContent label="Status"><Text>{words.title}</Text></LabeledContent> : null}
        </Section>
      ) : null}

      <Section title="">
        <TextField text={practice} placeholder="Switch to Shuddhalekhan to sync" onFocusChange={focused => { if (!focused) read(); }} />
      </Section>

      {learned ? <LearnedSpellings spellings={learned} /> : null}
      {keys ? <WhereTapsLand keys={keys} /> : null}

      <Section title="" footer={<Text>
        Stays on this iPhone. Nothing is learned in password, email, or web address fields.
      </Text>}>
        <Button label="Reset Tap Learning" role="destructive" onPress={reset} />
        {learnsSpellings ? <Button label="Erase Learned Spellings" role="destructive" onPress={erase} /> : null}
      </Section>
    </>
  );
}

function Progress({ taps, neededTaps, sessions, neededSessions }: { taps: number; neededTaps: number; sessions: number; neededSessions: number }) {
  const fraction = Math.min(1, taps / neededTaps, sessions / neededSessions);
  return (
    <>
      <ProgressView value={fraction} modifiers={[accessibilityLabel('Learning progress')]} />
      <LabeledContent label="Taps"><Text modifiers={[monospacedDigit()]}>{`${Math.min(taps, neededTaps)} of ${neededTaps}`}</Text></LabeledContent>
      <LabeledContent label="Typing Sessions"><Text modifiers={[monospacedDigit()]}>{`${Math.min(sessions, neededSessions)} of ${neededSessions}`}</Text></LabeledContent>
    </>
  );
}

function LearnedSpellings({ spellings }: { spellings: Spellings }) {
  const rates = fixRates(spellings);
  return (
    <>
      <Section title="What It Learned">
        <Count label="Words Typed" value={spellings.words} />
        <Count label="Spellings Learned" value={spellings.learned} />
        {spellings.own.length ? <WordList label="New Words" words={spellings.own} /> : null}
        {spellings.expected.length ? <WordList label="Words You Favour" words={spellings.expected} /> : null}
      </Section>

      <Section title="What It Changed">
        <Count label="Words Affected" value={spellings.changed} />
        <Count label="Taken Back" value={spellings.takenBack} />
        {spellings.changes.length ? (
          <DisclosureGroup label="Latest Changes">
            {spellings.changes.map((change, i) => <Detail key={`${i}-${change.typed}`} title={change.typed} detail={describeChange(change)} />)}
          </DisclosureGroup>
        ) : null}
      </Section>

      <Section title="Words You Went Back to Fix">
        <LabeledContent label={`First ${spellings.blockWords} Words`}><Text modifiers={[monospacedDigit()]}>{rates.length ? perHundred(rates[0]) : `${spellings.words} so far`}</Text></LabeledContent>
        {rates.length > 1 ? <LabeledContent label={`Latest ${spellings.blockWords} Words`}><Text modifiers={[monospacedDigit()]}>{perHundred(rates[rates.length - 1])}</Text></LabeledContent> : null}
      </Section>
    </>
  );
}

function Count({ label, value }: { label: string; value: number }) {
  return <LabeledContent label={label}><Text modifiers={[monospacedDigit()]}>{value.toLocaleString()}</Text></LabeledContent>;
}

const perHundred = (rate: number) => `${rate} per 100`;

function WordList({ label, words }: { label: string; words: Spellings['own'] }) {
  return (
    <DisclosureGroup label={label}>
      {words.map(word => <LabeledContent key={word.word} label={word.word}><Text modifiers={[monospacedDigit()]}>{describeUse(word)}</Text></LabeledContent>)}
    </DisclosureGroup>
  );
}

function Detail({ title, detail }: { title: string; detail: string }) {
  return (
    <VStack alignment="leading" spacing={2} modifiers={[accessibilityElement('combine')]}>
      <Text>{title}</Text>
      <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(color.muted)]}>{detail}</Text>
    </VStack>
  );
}

function WhereTapsLand({ keys }: { keys: TapLearningKeys }) {
  const { width: screen } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // An inset grouped row: 20 pt page margins and 16 pt row padding on each side, inside the safe area; iPad
  // and landscape rows are wider than a keyboard needs to be.
  const diagram = keyDiagram(keys, Math.min(480, Math.max(200, screen - insets.left - insets.right - 72)));
  const learned = diagram.keys.filter(k => k.taps > 0);
  const moved = diagram.keys.filter(k => k.moved);
  const dot = Math.max(6, Math.min(10, diagram.keys[0].frame.width / 4));
  const ring = dot + 6;
  return (
    <Section title="Where Your Taps Land" footer={<Text>Fainter dots mean fewer taps.</Text>}>
      <ZStack
        alignment="topLeading"
        modifiers={[
          frame({ width: diagram.width, height: diagram.height, alignment: 'topLeading' }),
          accessibilityElement('ignore'),
          accessibilityLabel(`Keyboard diagram: averages for ${learned.length} ${learned.length === 1 ? 'key' : 'keys'}, ${moved.length} with moved centres. Key by Key below lists each one.`),
        ]}
      >
        {diagram.keys.map(k => (
          <RoundedRectangle
            key={`key-${k.letter}-${k.frame.x}`}
            cornerRadius={5}
            modifiers={[foregroundStyle(color.raised), frame({ width: k.frame.width, height: k.frame.height }), offset({ x: k.frame.x, y: k.frame.y })]}
          />
        ))}
        {diagram.keys.map(k => (
          <Text
            key={`label-${k.letter}-${k.frame.x}`}
            modifiers={[font({ size: 11 }), foregroundStyle(color.muted), frame({ width: k.frame.width, height: 14 }), offset({ x: k.frame.x, y: k.frame.y + 2 })]}
          >
            {k.letter.toUpperCase()}
          </Text>
        ))}
        {diagram.keys.filter(k => k.taps > 0 || k.moved).map(k => (
          <Circle
            key={`centre-${k.letter}-${k.frame.x}`}
            modifiers={[foregroundStyle(clear), frame({ width: ring, height: ring }), centreRing,
              offset({ x: k.centre.x - ring / 2, y: k.centre.y - ring / 2 })]}
          />
        ))}
        {learned.map(k => (
          <Circle
            key={`landing-${k.letter}-${k.frame.x}`}
            modifiers={[foregroundStyle(color.blue), opacity(0.2 + 0.8 * k.strength), frame({ width: dot, height: dot }),
              offset({ x: k.landing.x - dot / 2, y: k.landing.y - dot / 2 })]}
          />
        ))}
      </ZStack>
      <HStack spacing={16} modifiers={[accessibilityHidden(true)]}>
        <Legend shape="dot" label="Average Tap" />
        <Legend shape="ring" label="Learned Key Centre" />
      </HStack>
      <DisclosureGroup label="Key by Key">
        {keyRows(keys).map(row => <Detail key={row.id} title={row.title} detail={row.detail} />)}
      </DisclosureGroup>
    </Section>
  );
}

function Legend({ shape, label }: { shape: 'dot' | 'ring'; label: string }) {
  return (
    <HStack spacing={6}>
      <Circle modifiers={shape === 'dot'
        ? [foregroundStyle(color.blue), frame({ width: 8, height: 8 })]
        : [foregroundStyle(clear), frame({ width: 12, height: 12 }), centreRing]} />
      <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(color.muted)]}>{label}</Text>
    </HStack>
  );
}
