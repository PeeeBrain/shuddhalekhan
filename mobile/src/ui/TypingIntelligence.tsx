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
  currentKeys, describeOffset, keyboardAutocorrect, fullEvidenceTaps, keyDiagram, tapLearningState,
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
  off: { title: 'Off', detail: 'The keyboard doesn’t learn where you tap, and reads only the standard key centres.' },
  turningOn: {
    title: 'Waiting for the keyboard',
    detail: 'Turns on the next time the keyboard connects to a keyboard session, which needs Allow Full Access. Start a session, then switch to Shuddhalekhan in any app.',
  },
  resetPending: {
    title: 'Reset waiting for the keyboard',
    detail: 'The keyboard forgets where you tap the next time it connects to a keyboard session, which needs Allow Full Access. Until then, it can still use what it learned.',
  },
  sessionOnly: {
    title: 'Learning until the keyboard closes',
    detail: 'Without Full Access, the keyboard keeps what it learns in memory and forgets it when iOS closes the keyboard.',
  },
  learning: { title: 'Learning', detail: 'Autocorrect keeps using the standard key centres until there is enough to go on.' },
  standingBy: {
    title: 'Learned, standing by',
    detail: 'Autocorrect uses the standard key centres for now: your recent taps fit them better, or the keyboard’s language doesn’t correct by where you tap. It switches to yours when they fit again.',
  },
  active: {
    title: 'In use',
    detail: 'Autocorrect reads your personal key centres in fields where it corrects. They can change which correction it picks, but it never corrects a word it would leave alone with the standard centres.',
  },
};

const autocorrectOff = {
  title: 'Learned, Autocorrect is off',
  detail: 'The keyboard keeps what it learned. Only autocorrect reads it, so nothing does while Autocorrect is off.',
};

/** The keyboard reports its profile whether or not Autocorrect, which reads it, is on, and which it is. */
function statusOf(state: Exclude<TapLearningState, { kind: 'off' }>, autocorrectIsOff: boolean) {
  return autocorrectIsOff && (state.kind === 'active' || state.kind === 'standingBy') ? autocorrectOff : status[state.kind];
}

const autocorrectPendingNote = ' Autocorrect’s new setting reaches the keyboard the next time it connects to a keyboard session.';

function footer(state: TapLearningState, autocorrectIsOff: boolean, autocorrectPending: boolean) {
  const note = autocorrectPending ? autocorrectPendingNote : '';
  return `${footerText(state, autocorrectIsOff)}${note}`;
}

function footerText(state: TapLearningState, autocorrectIsOff: boolean) {
  if (state.kind === 'off') {
    // Whether the keyboard still learns is unknown here: the app dropped its report on reset.
    if (state.resetPending) {
      return 'The keyboard forgets where you tap the next time it connects to a keyboard session, which needs Allow Full Access, and turns learning off if it hasn’t yet. Until then, it keeps what it learned.';
    }
    if (state.pending) return 'Turns off the next time the keyboard connects to a keyboard session. Once off, what it learned stays on the keyboard, unused, until you reset it.';
    return status.off.detail;
  }
  if (!autocorrectIsOff || state.kind === 'active' || state.kind === 'standingBy') return statusOf(state, autocorrectIsOff).detail;
  // Learning's and a pending reset's own notes speak of autocorrect using what it learned.
  if (state.kind === 'learning' || state.kind === 'resetPending') {
    const reset = state.kind === 'resetPending' ? ' The keyboard forgets where you tap the next time it connects to a keyboard session, which needs Allow Full Access.' : '';
    return `Autocorrect is off, so nothing reads what the keyboard learns until you turn it back on.${reset}`;
  }
  return `Autocorrect is off, so nothing reads what the keyboard learns until you turn it back on. ${status[state.kind].detail}`;
}

export function TypingIntelligence({ preferences, update }: { preferences: DictationPreferences; update: Update }) {
  const { stored, read } = useTapLearning();
  const state = tapLearningState(preferences, stored);
  const keys = currentKeys(state, stored);
  const { off: autocorrectIsOff, pending: autocorrectPending } = keyboardAutocorrect(state, preferences, stored);
  const reset = () => Alert.alert(
    'Reset Tap Learning?',
    'The keyboard forgets where you tap the next time it connects to a keyboard session, and this page forgets what the keyboard reported now.',
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Reset', style: 'destructive', onPress: () => { void update({ adaptiveTouchResetAt: Date.now() / 1000 }).then(read); } },
    ],
  );

  return (
    <>
      <Section
        title="Learn where I tap"
        footer={<Text>{footer(state, autocorrectIsOff, autocorrectPending)}</Text>}
      >
        <Toggle label="Learn Where I Tap" isOn={preferences.adaptiveTouch ?? false} onIsOnChange={adaptiveTouch => { void update({ adaptiveTouch }); }} />
        {state.kind !== 'off' ? <LabeledContent label="Status"><Text>{statusOf(state, autocorrectIsOff).title}</Text></LabeledContent> : null}
        {state.kind === 'learning' || state.kind === 'sessionOnly' ? <Progress {...state} /> : null}
        {stored && state.kind !== 'off' ? (
          <LabeledContent label="Last report">
            <Text>{new Date(stored.receivedAt * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</Text>
          </LabeledContent>
        ) : null}
      </Section>

      {keys ? <WhereTapsLand keys={keys} /> : state.kind === 'learning' || state.kind === 'sessionOnly' ? (
        <Section title="Where your taps land" footer={<Text>Shows here once a letter key has a few learned taps to average and the keyboard has reported them.</Text>}>
          <Text modifiers={[foregroundStyle(color.muted)]}>Not enough taps on any key yet.</Text>
        </Section>
      ) : null}

      <Section
        title="Privacy"
        footer={<Text>
          The keyboard learns only from words it can tell you meant: kept as typed, a suggestion you picked, or a word you fixed. It
          never learns in password, email, web address, or other fields that turn off autocorrection. It keeps, per key, the weighted
          average of where your recent taps landed and how many taps that rests on: no letters, words, times, or single taps. With
          Full Access it saves these on this iPhone, left out of backups; without, it forgets them when iOS closes the keyboard. It
          sends the same averages to this app over the keyboard session, a connection inside this iPhone, and this app keeps only the
          latest report, also left out of backups.
        </Text>}
      >
        <Text>What tap learning keeps never leaves this iPhone.</Text>
      </Section>

      <Section footer={<Text>Erases what the keyboard learned the next time it connects to a keyboard session. Turning learning off keeps it, unused, until you reset.</Text>}>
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
      <LabeledContent label="Learned taps"><Text modifiers={[monospacedDigit()]}>{`${Math.min(taps, neededTaps)} of ${neededTaps}`}</Text></LabeledContent>
      <LabeledContent label="Keyboard sessions"><Text modifiers={[monospacedDigit()]}>{`${Math.min(sessions, neededSessions)} of ${neededSessions}`}</Text></LabeledContent>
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
  const moved = learned.filter(k => keys.centreX[diagram.keys.indexOf(k)] || keys.centreY[diagram.keys.indexOf(k)]).length;
  const dot = Math.max(6, Math.min(10, diagram.keys[0].frame.width / 4));
  const ring = dot + 6;
  return (
    <Section
      title="Where your taps land"
      footer={<Text>{`Averages, not a record of each tap. A dot is the weighted average of where your recent taps on that key landed; fainter dots rest on fewer taps (full at ${fullEvidenceTaps}). A ring is the personal centre autocorrect reads while learning is in use. It moves toward the dot in small steps, at most 30% of a key from the standard centre, and stays still on keys with little to go on.`}</Text>}
    >
      <ZStack
        alignment="topLeading"
        modifiers={[
          frame({ width: diagram.width, height: diagram.height, alignment: 'topLeading' }),
          accessibilityElement('ignore'),
          accessibilityLabel(`Keyboard diagram: averages for ${learned.length} keys, ${moved} with moved centres. Key by key below lists each one.`),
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
        {learned.map(k => (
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
        <Legend shape="dot" label="Average landing" />
        <Legend shape="ring" label="Personal centre" />
      </HStack>
      <DisclosureGroup label="Key by key">
        {keyRows(keys).map(row => (
          <VStack key={row.id} alignment="leading" spacing={2} modifiers={[accessibilityElement('combine')]}>
            <Text>{row.title}</Text>
            <Text modifiers={[font({ size: 13 }), foregroundStyle(color.muted)]}>{row.detail}</Text>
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
      <Text modifiers={[font({ size: 13 }), foregroundStyle(color.muted)]}>{label}</Text>
    </HStack>
  );
}

const keyRows = (keys: TapLearningKeys) => keys.letters.map((letter, i) => ({
  id: `${letter}-${keys.x[i]}`,
  title: letter.toUpperCase(),
  detail: keys.landTaps[i] === 0 ? 'Not enough taps to show yet'
    : `Taps land ${describeOffset(keys.landX[i], keys.landY[i])} (about ${keys.landTaps[i]} taps). Centre: ${
      keys.centreX[i] || keys.centreY[i] ? `moved ${describeOffset(keys.centreX[i], keys.centreY[i])}` : 'standard'}.`,
}));
