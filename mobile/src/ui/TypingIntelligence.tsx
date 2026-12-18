import { useCallback, useEffect, useState } from 'react';
import { Alert, AppState, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Button, Circle, DisclosureGroup, HStack, LabeledContent, ProgressView, RoundedRectangle, Section, Text, Toggle, VStack, ZStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityElement, accessibilityHidden, accessibilityLabel, font, foregroundStyle, frame, monospacedDigit, offset, opacity,
  strokeBorder,
} from '@expo/ui/swift-ui/modifiers';
import { getTapLearning, onTapLearning, type DictationPreferences } from '../dictation-preferences';
import {
  currentKeys, keyboardAutocorrect, keyDiagram, keyRows, tapLearningState,
  type TapLearningKeys, type TapLearningReport, type TapLearningState,
} from '../tap-learning';
import { color } from './kit';
import type { useDictation } from './useDictation';

type Update = ReturnType<typeof useDictation>['update'];

const clear = '#00000000';
const centreRing = strokeBorder({ content: color.ochre, style: { lineWidth: 1.5 }, shape: 'circle' });

/** The keyboard's last report: read when the page opens or the app returns, and when the keyboard sends one. No polling. */
function useTapLearning() {
  const [stored, setStored] = useState<TapLearningReport | null>(null);
  const read = useCallback(() => { void getTapLearning().then(setStored, () => {}); }, []);
  useEffect(() => {
    read();
    const stopReports = onTapLearning(read);
    const subscription = AppState.addEventListener('change', next => { if (next === 'active') read(); });
    return () => { stopReports(); subscription.remove(); };
  }, [read]);
  return { stored, read };
}

const status: Record<TapLearningState['kind'], { title: string; detail: string }> = {
  off: { title: 'Off', detail: 'Adapts Autocorrect to where you tap. Learned taps are kept until you reset them.' },
  turningOn: { title: 'Waiting for Keyboard', detail: 'Switch to Shuddhalekhan during a keyboard session with Full Access.' },
  resetPending: { title: 'Reset Pending', detail: 'Switch to Shuddhalekhan during a keyboard session with Full Access to finish resetting.' },
  sessionOnly: { title: 'Learning (Temporary)', detail: 'Without Full Access, learned taps are forgotten when the keyboard closes.' },
  learning: { title: 'Learning', detail: 'Autocorrect uses your taps once it has enough of them.' },
  standingBy: { title: 'Not in Use', detail: 'Your recent taps fit the standard keys better, or your keyboard language doesn’t use tap learning.' },
  active: { title: 'In Use', detail: 'Autocorrect reads where you tap. It never corrects a word it would otherwise leave alone.' },
};

const autocorrectOff = { title: 'Autocorrect Off', detail: 'What it learned is kept for when Autocorrect is back on.' };

/** The keyboard reports its profile whether or not Autocorrect, which reads it, is on, and which it is. */
function statusOf(state: Exclude<TapLearningState, { kind: 'off' }>, autocorrectIsOff: boolean) {
  return autocorrectIsOff && (state.kind === 'active' || state.kind === 'standingBy') ? autocorrectOff : status[state.kind];
}

const autocorrectPendingNote = ' The Autocorrect change applies once the keyboard picks it up.';

function footer(state: TapLearningState, autocorrectIsOff: boolean, autocorrectPending: boolean) {
  if (autocorrectIsOff && autocorrectPending && state.kind === 'learning') return 'Autocorrect turns on once the keyboard picks it up.';
  const note = autocorrectPending ? autocorrectPendingNote : '';
  return `${footerText(state, autocorrectIsOff, autocorrectPending)}${note}`;
}

/** Follows Autocorrect as the keyboard applied it, so it agrees with Status until the keyboard picks up a change. */
function footerText(state: TapLearningState, autocorrectIsOff: boolean, autocorrectPending: boolean) {
  if (state.kind === 'off') {
    // Whether the keyboard still learns is unknown here: the app dropped its report on reset.
    if (state.resetPending) return 'Switch to Shuddhalekhan during a keyboard session with Full Access to finish resetting and turning off.';
    if (state.pending) return 'Switch to Shuddhalekhan during a keyboard session with Full Access to finish turning off. Learned taps are kept until you reset them.';
    return status.off.detail;
  }
  if (!autocorrectIsOff || state.kind === 'active' || state.kind === 'standingBy') return statusOf(state, autocorrectIsOff).detail;
  // Already switched on and waiting for the keyboard: don't ask for it again.
  if (autocorrectPending) return state.kind === 'resetPending' ? status.resetPending.detail : status[state.kind].detail;
  const reset = state.kind === 'resetPending' ? ` ${status.resetPending.detail}` : '';
  return `Turn on Autocorrect to use learned taps.${state.kind === 'learning' || state.kind === 'resetPending' ? reset : ` ${status[state.kind].detail}`}`;
}

export function TypingIntelligence({ preferences, update }: { preferences: DictationPreferences; update: Update }) {
  const { stored, read } = useTapLearning();
  const state = tapLearningState(preferences, stored);
  const keys = currentKeys(state, stored);
  const { off: autocorrectIsOff, pending: autocorrectPending } = keyboardAutocorrect(state, preferences, stored);
  const reset = () => Alert.alert(
    'Reset Tap Learning?',
    'Clears learned taps the next time you switch to Shuddhalekhan during a keyboard session with Full Access.',
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Reset', style: 'destructive', onPress: () => { void update({ adaptiveTouchResetAt: Date.now() / 1000 }).then(read); } },
    ],
  );

  return (
    <>
      <Section
        title=""
        footer={<Text>{footer(state, autocorrectIsOff, autocorrectPending)}</Text>}
      >
        <Toggle label="Learn Where I Tap" isOn={preferences.adaptiveTouch ?? false} onIsOnChange={adaptiveTouch => { void update({ adaptiveTouch }); }} />
        {state.kind !== 'off' ? <LabeledContent label="Status"><Text>{statusOf(state, autocorrectIsOff).title}</Text></LabeledContent> : null}
        {state.kind === 'learning' || state.kind === 'sessionOnly' ? <Progress {...state} /> : null}
      </Section>

      {keys ? <WhereTapsLand keys={keys} /> : state.kind === 'learning' || state.kind === 'sessionOnly' ? (
        <Section title="Where Your Taps Land">
          <Text modifiers={[foregroundStyle(color.muted)]}>Not enough taps yet.</Text>
        </Section>
      ) : null}

      <Section title="" footer={<Text>
        Only per-key tap averages and counts are kept, on this iPhone and out of backups. The keyboard never learns in password,
        email, or web address fields.
      </Text>}>
        <Button label="Reset Tap Learning" role="destructive" onPress={reset} />
      </Section>
    </>
  );
}

function Progress({ taps, neededTaps, sessions, neededSessions }: { taps: number; neededTaps: number; sessions: number; neededSessions: number }) {
  const fraction = Math.min(1, taps / neededTaps, sessions / neededSessions);
  return (
    <>
      <ProgressView value={fraction} modifiers={[accessibilityLabel('Learning progress')]} />
      <LabeledContent label="Learned Taps"><Text modifiers={[monospacedDigit()]}>{`${Math.min(taps, neededTaps)} of ${neededTaps}`}</Text></LabeledContent>
      <LabeledContent label="Typing Sessions"><Text modifiers={[monospacedDigit()]}>{`${Math.min(sessions, neededSessions)} of ${neededSessions}`}</Text></LabeledContent>
    </>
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
          accessibilityLabel(`Keyboard diagram: averages for ${learned.length} keys, ${moved.length} with moved centres. Key by Key below lists each one.`),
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
        {keyRows(keys).map(row => (
          <VStack key={row.id} alignment="leading" spacing={2} modifiers={[accessibilityElement('combine')]}>
            <Text>{row.title}</Text>
            <Text modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(color.muted)]}>{row.detail}</Text>
          </VStack>
        ))}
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

