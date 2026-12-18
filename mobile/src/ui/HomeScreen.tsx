import { useContext, useEffect, useEffectEvent, useRef, useState } from 'react';
import * as Clipboard from 'expo-clipboard';
import { AccessibilityInfo, ActivityIndicator, Alert, Animated, Keyboard, KeyboardAvoidingView, Linking, TextInput, Easing, Pressable, ScrollView, type ScrollViewInstance, Share, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Host, Picker, Text as NativeText } from '@expo/ui/swift-ui';
import { disabled as nativeDisabled, frame, pickerStyle, tag } from '@expo/ui/swift-ui/modifiers';
import { humanizeName } from '@shuddhalekhan/shared/mcp';
import { styleLabel, vocabularySummary } from '../dictation-preferences';
import { isParakeetLanguage, languageLabel } from '../languages';
import { SAVED_ANSWER_KEPT } from '../controller';
import { agentCredentialsReady, transcriptionProviders, transcriptionReady } from '../providers';
import type { useMobileApp } from '../useMobileApp';
import type { AgentStep } from '@shuddhalekhan/shared/agent-loop';
import { ActionRow, Button, Card, Glyph, IconButton, ReducedMotionContext, color, styles as kit, type } from './kit';
import { Markdown } from './Markdown';
import { useDictation } from './useDictation';
import type { SettingsPage } from './SettingsScreen';

type App = ReturnType<typeof useMobileApp>;
type Intent = App['intent'];

const busyLabel: Partial<Record<App['phase'], string>> = {
  loading: 'Loading settings…',
  requestingPermission: 'Waiting for microphone permission…',
  transcribing: 'Transcribing…',
  finishing: 'Finishing…',
  running: 'Agent is working…',
  awaitingApproval: 'Waiting for your approval…',
};
// Short Title Case versions for the record button; the dock line keeps the full status.
const busyButton: Partial<Record<App['phase'], string>> = {
  loading: 'Loading…',
  requestingPermission: 'Starting…',
  transcribing: 'Transcribing…',
  finishing: 'Finishing…',
  running: 'Working…',
  awaitingApproval: 'Awaiting Approval',
};
// Statuses that only restate "nothing is happening" stay off screen.
const restStatus = new Set(['Ready to record.', 'Done.']);
// Generic progress the record button already shows; the dock keeps specific activity like "Using …" and warnings.
const buttonStatus = new Set(['Cancelling…', 'Loading settings…', 'Requesting microphone access…', 'Preparing the microphone…', 'Recording dictation…',
  'Recording agent command…', 'Transcribing…', 'Starting agent…', 'Waiting for the agent…', 'Waiting for your tool approval…', 'Agent finished.']);

export function HomeScreen({ app, picked, setPicked, onOpenSettings, onReviewApproval }: { app: App; picked: Intent; setPicked: (intent: Intent) => void; onOpenSettings: (page?: SettingsPage) => void; onReviewApproval: () => void }) {
  const { settings, phase, transcript, response, status, error } = app;
  const { preferences, readiness } = useDictation();
  const [editing, setEditing] = useState(false);
  const scroll = useRef<ScrollViewInstance>(null);
  useEffect(() => {
    if (phase !== 'idle') { Keyboard.dismiss(); setEditing(false); }
  }, [phase]);
  // Each mode starts at its top; a run in progress keeps the reader where they are.
  useEffect(() => { scroll.current?.scrollTo({ y: 0, animated: false }); }, [picked]);
  const idle = phase === 'idle';
  // While a run is in flight the hook's intent is the truth; the picker only matters at rest.
  const agentResult = app.intent === 'agent' && !!(transcript || response || app.turns.length);
  // Only the saved answer whose removal failed is left: Home offers to remove it, with nothing else to show.
  const onlySavedAnswer = app.savedAnswerKept && !agentResult;
  const hasAnswer = agentResult || app.savedAnswerKept;
  // A saved answer keeps the Agent segment after Agent Mode is turned off, so it can still be read, copied, or cleared.
  const showsAgent = settings.agentEnabled || hasAnswer;
  const intent: Intent = idle ? (showsAgent ? picked : 'dictation') : app.intent;
  const onDevice = settings.transcriptionSource === 'on-device';
  const configured = onDevice ? app.localModel.kind === 'ready' : transcriptionReady(settings);
  const canRetry = idle && settings.agentEnabled && transcript.trim() !== '';
  const agentReady = settings.agentProvider === 'chatgpt'
    ? app.chatgpt.status === 'signed-in' && app.chatgpt.planUsage
    : agentCredentialsReady(settings);
  const denied = readiness?.microphone === 'denied';
  const source = onDevice ? 'On This iPhone' : transcriptionProviders.find(p => p.value === settings.transcriptionProvider)?.label;
  const writing = intent === 'dictation';
  const current = (status && !restStatus.has(status) ? status : '') || busyLabel[phase] || '';
  // Idle status belongs to the mode that set it: switching Draft and Agent hides it but doesn't announce it again.
  // The button already says Cancelling…; the dock keeps only what follows it.
  const line = !idle || intent === app.intent ? current.replace(/^Cancelling… /, '') : '';
  // iOS ignores accessibilityLiveRegion, so VoiceOver hears changes only when announced. One announcement per
  // change (an error wins), and none for what was already on screen when Home mounted.
  // "Done." stays off screen but is still spoken, so a finished run is never silent. Nothing is spoken while
  // the microphone is opening or recording: it would hear it, and the button already says what is happening.
  const micOpen = phase === 'requestingPermission' || phase === 'recording';
  const spoken = micOpen ? '' : error || current || (status === 'Done.' ? status : '');
  const mounted = useRef(false);
  useEffect(() => {
    if (mounted.current && spoken) AccessibilityInfo.announceForAccessibility(spoken);
    mounted.current = true;
  }, [spoken]);
  // Notices (an expired approval, background work stopped) are announced once each, apart from progress.
  const notice = micOpen ? '' : app.activityNotice;
  const noticeMounted = useRef(false);
  useEffect(() => {
    if (noticeMounted.current && notice) AccessibilityInfo.announceForAccessibilityWithOptions(notice, { queue: true });
    noticeMounted.current = true;
  }, [notice]);

  return (
    <SafeAreaView style={home.screen}>
      <View style={home.header}>
        <View style={home.side}>
          {editing && app.keyboardSession.active ? (
            <>
              <Button label="Stop Session" kind="destructive" small onPress={() => { void app.stopKeyboardSession(); }} />
              <SessionClock seconds={app.keyboardSession.remainingSeconds} />
            </>
          ) : null}
        </View>
        {showsAgent && !editing ? (
          <Host matchContents colorScheme="dark">
            <Picker label="Mode" selection={intent} onSelectionChange={value => setPicked(value === 'agent' ? 'agent' : 'dictation')}
              modifiers={[pickerStyle('segmented'), frame({ width: 210 }), nativeDisabled(!idle)]}>
              <NativeText modifiers={[tag('dictation')]}>Dictation</NativeText>
              <NativeText modifiers={[tag('agent')]}>Agent</NativeText>
            </Picker>
          </Host>
        ) : null}
        <View style={[home.side, { justifyContent: 'flex-end' }]}>
          {editing ? <Button label="Done" kind="primary" small onPress={Keyboard.dismiss} />
            : <IconButton symbol="gearshape" label="Settings" disabled={!idle} onPress={() => onOpenSettings()} />}
        </View>
      </View>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <ScrollView ref={scroll} keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled" contentContainerStyle={home.content}>
          <View style={home.row}>
            <Text style={[type.largeTitle, { maxWidth: '100%' }]} accessibilityRole="header">{writing ? 'Draft' : 'Agent'}</Text>
            {writing && idle && !editing && app.draft ? <Button label="Clear" kind="destructive" onPress={() =>
              Alert.alert('Clear This Draft?', undefined, [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Clear', style: 'destructive', onPress: () => app.editDraft('') },
              ])} /> : null}
            {!writing && idle && hasAnswer ? <Button label="Clear" kind="destructive" onPress={() =>
              Alert.alert(onlySavedAnswer ? 'Remove Saved Answer?' : 'Clear This Conversation?', undefined, [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Clear', style: 'destructive', onPress: app.clearResults },
              ])} /> : null}
          </View>
          {error && (phase === 'loading' || !idle || intent === app.intent) ? (
            <Card>
              <Text style={[type.body, { color: color.red }]} selectable accessibilityRole="alert">{error}</Text>
              {phase !== 'loading' ? <Button label="Dismiss" kind="ghost" small onPress={app.dismissError} /> : (
                <Button label="Reset Saved Settings" kind="destructive" small onPress={() => Alert.alert(
                  'Reset Saved Settings?',
                  'Removes your saved provider settings, API keys, and MCP servers.',
                  [{ text: 'Cancel', style: 'cancel' }, { text: 'Reset Settings', style: 'destructive', onPress: () => { void app.resetSettings(); } }],
                )} />
              )}
            </Card>
          ) : null}

          {app.activityNotice && !(onlySavedAnswer && !writing && app.activityNotice === SAVED_ANSWER_KEPT) ? <Text style={type.footnote} accessibilityLiveRegion="polite">{app.activityNotice}</Text> : null}

          {app.approval ? (
            <Card agent>
              <Text style={type.headline}>{humanizeName(app.approval.toolName)}</Text>
              <Text style={type.footnote}>From {app.approval.serverName}</Text>
            </Card>
          ) : null}

          {writing && phase === 'loading' && error ? null : writing ? (
            <>
              {idle ? (
                <View style={home.tools}>
                  <Button small label={preferences ? `Style: ${styleLabel(preferences.style)}` : 'Style'} onPress={() => { Keyboard.dismiss(); onOpenSettings('style'); }} />
                  <Button small label={preferences ? `Vocabulary: ${vocabularySummary(preferences)}` : 'Vocabulary'} onPress={() => { Keyboard.dismiss(); onOpenSettings('vocabulary'); }} />
                </View>
              ) : null}
              <TextInput
                accessibilityLabel="Dictation draft" multiline scrollEnabled
                placeholder={!idle ? '' : configured && !denied && !editing ? 'Type or dictate' : 'Type here'}
                placeholderTextColor={color.muted} selectionColor={color.blue}
                keyboardAppearance="dark" editable={idle} value={app.draft} onChangeText={app.editDraft}
                onFocus={() => setEditing(true)} onBlur={() => setEditing(false)} style={home.editor}
              />
              {idle && app.draft.trim() ? (
                <View style={kit.buttons}>
                  <CopyShare text={app.draft} />
                  {settings.agentEnabled ? <Button label={agentReady ? 'Send to Agent' : 'Set Up Agent Mode'} small kind="agent" onPress={agentReady ? app.sendDraft : () => { Keyboard.dismiss(); onOpenSettings('agent'); }} /> : null}
                  {app.draftBeforeTake !== null ? (
                    <Button label="Undo Dictation" kind="ghost" small onPress={() => {
                      if (app.draftBeforeTake !== null) app.editDraft(app.draftBeforeTake);
                    }} />
                  ) : null}
                </View>
              ) : null}
              {idle && !editing && app.draft.trim() ? <Text style={type.footnote}>Drafts aren’t kept after the app closes.</Text> : null}
            </>
          ) : onlySavedAnswer ? (
            <Card agent><Text style={type.footnote}>The previous answer is still saved. Tap Clear to remove it.</Text></Card>
          ) : hasAnswer ? (
            <Card agent>
              {app.turns.map((turn, index) => (
                <View key={index} style={home.turn}>
                  <Bubble text={turn.command} />
                  <Markdown>{turn.response}</Markdown>
                </View>
              ))}
              {transcript ? <Bubble text={transcript} /> : null}
              {response ? <Steps steps={app.steps} /> : null}
              {response ? <Markdown>{response}</Markdown> : null}
              {response || (idle && transcript) ? (
                <View style={kit.buttons}>
                  <CopyShare text={response || transcript} />
                  {canRetry && agentReady && !response ? <Button label="Send Again" small kind="agent" onPress={app.retryAgent} /> : null}
                </View>
              ) : null}
            </Card>
          ) : null}
          {idle && !editing && writing && !app.keyboardSession.active ? (
            <KeyboardSession app={app} denied={denied} minutes={preferences?.sessionMinutes ?? 10} onSetUp={() => onOpenSettings('keyboard')} />
          ) : null}
        </ScrollView>
        {phase === 'loading' && error ? null : <View style={home.dock}>
          {idle && !editing && !denied && !configured && onDevice ? (
            <Text style={[type.footnote, home.status]}>{localModelHint(app.localModel)}</Text>
          ) : null}
          {app.keyboardSession.active && !editing ? <KeyboardSession app={app} denied={denied} minutes={preferences?.sessionMinutes ?? 10} onSetUp={() => onOpenSettings('keyboard')} /> : null}
          {line && !error && !buttonStatus.has(line) && line !== busyLabel[phase] ? <Text style={[type.footnote, home.status]} accessibilityLiveRegion="polite">{line}</Text>
            : phase === 'recording' && !status.startsWith('Cancelling') ? <Text style={[type.footnote, home.status]}>Recording…</Text> : null}
          {idle && configured && !denied && !editing ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Change Transcription Settings" accessibilityValue={{ text: `${languageLabel(settings.language)}, ${source}` }} onPress={() => onOpenSettings('transcription')} style={({ pressed }) => [home.source, pressed && { opacity: 0.55 }]}>
              <Text style={type.footnote}>{languageLabel(settings.language)} · {source}</Text>
              <Text style={[type.footnote, { color: color.blue }]}>Change</Text>
            </Pressable>
          ) : null}
          {idle && (!configured || denied) ? (
            <Button label={denied ? 'Allow Microphone in Settings' : 'Set Up Transcription'} wide kind="primary" onPress={() => { if (denied) void Linking.openSettings(); else { Keyboard.dismiss(); onOpenSettings('transcription'); } }} />
          ) : idle && !writing && !settings.agentEnabled ? (
            <Button label="Enable Agent Mode" wide kind="agent" onPress={() => onOpenSettings('agent')} />
          ) : idle && !writing && !agentReady ? (
            <Button label="Set Up Agent Mode" wide kind="agent" onPress={() => onOpenSettings('agent')} />
          ) : <RecordControl app={app} intent={intent} configured={configured} onReviewApproval={onReviewApproval} />}
        </View>}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const easeOut = Easing.out(Easing.exp);

/**
 * One control through idle, recording, and busy, so state changes animate instead of remounting.
 * Motion is transform and opacity only, on the native driver. While recording, a halo in the mode's
 * shape follows the microphone level; under Reduce Motion it holds still.
 */
function RecordControl({ app, intent, configured, onReviewApproval }: { app: App; intent: Intent; configured: boolean; onReviewApproval: () => void }) {
  const reduceMotion = useContext(ReducedMotionContext);
  const { phase } = app;
  const agent = intent === 'agent';
  const tint = agent ? color.vermilion : color.blue;
  const shape = { borderRadius: 17 };
  // After Cancel, one disabled Cancelling… control stands in until cleanup settles.
  const cancelling = phase !== 'idle' && app.status.startsWith('Cancelling');
  const recording = phase === 'recording' && !cancelling;
  const busy = !recording && phase !== 'idle' && phase !== 'loading';
  // A pending approval turns the control into its Review action, so it is always reachable from the dock.
  const reviewing = !!app.approval && !cancelling;
  const loading = phase === 'loading';
  const mode = recording ? 'recording' : busy ? 'busy' : 'idle';
  const action = cancelling ? 'Cancelling…' : reviewing ? 'Review Request' : recording ? agent ? 'Stop and Send' : 'Stop' : phase === 'loading' ? 'Loading…' : busy ? busyButton[phase] ?? '' : agent ? app.canReply ? 'Record Reply' : 'Ask Agent' : app.draft ? 'Dictate More' : 'Dictate';

  const [press] = useState(() => new Animated.Value(1));
  const [settle] = useState(() => new Animated.Value(1));
  const [level] = useState(() => new Animated.Value(0));
  // Built once: the timer re-renders this every second, and fresh nodes would re-attach the native animation.
  const [scale] = useState(() => Animated.multiply(press, settle));
  const [halo] = useState(() => ({
    opacity: level.interpolate({ inputRange: [0, 1], outputRange: [0.14, 0.26] }),
    transform: [{ scale: level.interpolate({ inputRange: [0, 1], outputRange: [1, 1.045] }) }],
  }));
  const pressedWhileRecording = useRef<boolean | null>(null);
  const pressTo = (toValue: number) => {
    if (!reduceMotion) Animated.spring(press, { toValue, speed: toValue < 1 ? 50 : 24, bounciness: 0, useNativeDriver: true }).start();
  };

  // Each state change lands as a short settle from slightly smaller, so the control visibly answers.
  const shown = useRef(mode);
  useEffect(() => {
    if (shown.current === mode) return;
    shown.current = mode;
    if (reduceMotion) return;
    settle.setValue(0.9);
    Animated.timing(settle, { toValue: 1, duration: 240, easing: easeOut, useNativeDriver: true }).start();
  }, [mode, reduceMotion, settle]);

  // About 11 readings a second, only while recording; each one eases the halo toward the new level.
  // Under Reduce Motion the halo holds still at rest, so nothing is polled.
  const readLevel = useEffectEvent(app.inputLevel);
  useEffect(() => {
    level.setValue(0);
    if (!recording || reduceMotion) return;
    const timer = setInterval(() => {
      Animated.timing(level, { toValue: readLevel(), duration: 90, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
    }, 90);
    return () => clearInterval(timer);
  }, [recording, reduceMotion, level]);

  // A keyboard session gives up the microphone to a tap here, but not mid-utterance.
  const off = !recording && !reviewing && (phase !== 'idle' || !configured || app.keyboardSession.busy || app.keyboardSession.starting);
  const limit = app.recordingLimit;
  const m = Math.floor(app.elapsedSeconds / 60);
  const s = String(app.elapsedSeconds % 60).padStart(2, '0');
  // Switch from elapsed time to a countdown before the provider stops the take.
  const left = limit - app.elapsedSeconds;
  const ending = left <= 10;

  return (
    <View style={home.transport}>
      {recording || (busy && !cancelling && phase !== 'finishing') ? <Button label="Cancel" onPress={app.cancel} /> : null}
      <View style={home.record}>
        {recording ? <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, shape, { backgroundColor: tint }, halo]} /> : null}
        <Animated.View style={{ width: '100%', transform: [{ scale }] }}>
          <Pressable
            // A press acts as what it was when the finger landed: holding Stop through an auto-stop must not start a recording.
            onPress={() => {
              const landed = pressedWhileRecording.current;
              pressedWhileRecording.current = null;
              if (landed !== null && landed !== recording) return;
              if (reviewing) return onReviewApproval();
              void (recording ? app.stopRecording() : app.startRecording(intent));
            }}
            // Touch start, not press-in: press-in fires again when a held finger slides back over the button.
            onTouchStart={() => { pressedWhileRecording.current = recording; }}
            onPressIn={() => pressTo(0.94)}
            onPressOut={() => pressTo(1)}
            disabled={off}
            accessibilityRole="button"
            accessibilityLabel={action}
            accessibilityValue={recording ? { text: ending ? `Stops in ${count(Math.max(0, left), 'second')}` : `${count(Number(m), 'minute')} ${count(Number(s), 'second')}` } : undefined}
            accessibilityHint={reviewing ? 'Shows what the tool will do.' : recording ? agent ? 'Sends your command to the agent.' : 'Adds the transcription to your draft.'
              : busy || loading ? undefined
              : `Records up to ${limit % 60 === 0 ? `${limit / 60} minutes` : `${limit} seconds`}${app.keyboardSession.active ? ' and ends the keyboard session' : ''}`}
            accessibilityState={{ disabled: off, busy: (busy && phase !== 'awaitingApproval') || loading }}
            style={({ pressed }) => [home.button, shape, { backgroundColor: (busy && !reviewing) || loading ? color.raised : agent ? color.agentPrimary : color.primary, opacity: pressed || (off && !busy && !loading) ? 0.55 : 1 }]}
          >
            {recording ? <Glyph name="stop.fill" size={18} tint={color.onSignal} />
              : reviewing ? <Glyph name="checkmark.shield" size={18} tint={color.onSignal} />
              : phase === 'awaitingApproval' ? null
                : busy || loading ? <ActivityIndicator color={tint} />
                : <Glyph name="waveform" size={20} tint={color.onSignal} />}
            <Text style={[type.headline, { color: (busy && !reviewing) || loading ? tint : color.onSignal, flexShrink: 1 }]}>
              {action}
            </Text>
            {recording ? <Text style={[type.headline, home.timer, { color: color.onSignal, flexShrink: 1 }]}>{ending ? `Stops in ${Math.max(0, left)} s` : `${m}:${s}`}</Text> : null}
          </Pressable>
        </Animated.View>
      </View>
    </View>
  );
}

// Native owns the session; this only starts, shows, and stops it. The countdown keeps the open mic obvious.
// While the draft is being edited the session card is hidden; this keeps the open microphone visible.
function SessionClock({ seconds }: { seconds: number }) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return (
    <Text style={[type.footnote, home.clock, seconds <= 60 && { color: color.ochre }]} accessibilityLabel={`Microphone on, ${count(m, 'minute')} ${count(s, 'second')} left`}>
      Mic On · {m}:{String(s).padStart(2, '0')}
    </Text>
  );
}

function KeyboardSession({ app, denied, minutes, onSetUp }: { app: App; denied: boolean; minutes: number; onSetUp: () => void }) {
  const session = app.keyboardSession;

  if (!session.available) return null;
  if (session.active) {
    const m = Math.floor(session.remainingSeconds / 60);
    const s = String(session.remainingSeconds % 60).padStart(2, '0');
    return (
      <Card>
        <View style={home.sessionRow}>
          <View style={{ flexGrow: 1, flexBasis: 135, gap: 2 }}>
            <Text style={type.headline} accessibilityRole="header">Microphone On</Text>
            <Text style={type.footnote}>
              {session.remainingSeconds === 0 && session.busy ? 'Finishing…' : 'Switch apps to dictate. Recording here ends the session.'}
            </Text>
          </View>
          <Text style={[type.title, home.timer, { color: session.remainingSeconds <= 60 ? color.ochre : color.blue }]} accessibilityLabel={`${count(m, 'minute')} ${count(Number(s), 'second')} left`}>
            {m}:{s}
          </Text>
          <Button label="Stop" accessibilityLabel="Stop Keyboard Session" kind="destructive" small onPress={() => { void app.stopKeyboardSession(); }} />
        </View>
      </Card>
    );
  }
  const supported = isParakeetLanguage(app.settings.language);
  const ready = supported && app.localModel.kind === 'ready';
  const model = app.localModel;
  const detail = !supported ? `Parakeet doesn’t support ${languageLabel(app.settings.language)}.`
    : model.kind === 'unavailable' ? 'Needs an app update.'
      : model.kind === 'downloading' || model.kind === 'installing' || model.kind === 'checking' ? 'Available when Parakeet is ready.'
          : !ready ? 'Needs the on-device Parakeet model.'
            : app.preparingModel ? 'Preparing Parakeet…'
            : denied ? 'Needs microphone access.'
              : session.endedReason ? `Last session ended: ${session.endedReason.replace(/\.?$/, '.')}`
                : `Dictate in other apps for ${minutes} minutes.`;
  if (!ready) return (
    <View style={kit.group}>
      <ActionRow title="Set Up Keyboard" detail={detail} onPress={onSetUp} disabled={app.phase !== 'idle'} />
    </View>
  );
  return (
    <View style={home.sessionRow}>
      <View style={[kit.group, { flexGrow: 1, flexBasis: 160 }]}>
        <ActionRow title="Keyboard Session" detail={detail} onPress={onSetUp} disabled={session.starting} />
      </View>
      <Button
        label={session.starting ? 'Starting…' : 'Start'}
        accessibilityLabel={session.starting ? 'Starting Keyboard Session' : 'Start Keyboard Session'}
        kind="secondary"
        small
        disabled={session.starting || denied || app.phase !== 'idle'}
        onPress={() => {
          app.startKeyboardSession().catch((e: unknown) => Alert.alert('Keyboard Session', e instanceof Error ? e.message : 'Could not start the session.'));
        }}
      />
    </View>
  );
}

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;

function localModelHint(model: App['localModel']): string {
  switch (model.kind) {
    case 'checking': return 'Checking Parakeet…';
    case 'ready': return '';
    case 'downloading': return `Downloading Parakeet… ${Math.round(model.fraction * 100)}%`;
    case 'installing': return 'Preparing Parakeet. This can take a few minutes.';
    case 'unavailable': return 'Update Shuddhalekhan to use Parakeet.';
    case 'error': return 'Parakeet couldn’t be installed.';
    case 'missing': return 'Parakeet isn’t downloaded.';
  }
}

/** A spoken Agent command, shown as the user's side of the conversation. */
function Bubble({ text }: { text: string }) {
  return (
    <View style={home.bubble}>
      <Text style={type.body} selectable accessibilityLabel={`Your command: ${text}`}>{text}</Text>
    </View>
  );
}

/** What the agent said and which tools it called on the way to the answer, folded until tapped. */
function Steps({ steps }: { steps: AgentStep[] }) {
  const [open, setOpen] = useState(false);
  if (steps.length === 0) return null;
  return (
    <View style={home.steps}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={({ pressed }) => pressed && { opacity: 0.55 }}>
        <View style={home.stepsToggle}>
          <Glyph name={open ? 'chevron.down' : 'chevron.right'} size={11} tint={color.muted} />
          <Text style={[type.caption, { flexShrink: 1 }]}>
            Agent Activity
          </Text>
        </View>
      </Pressable>
      {open ? steps.map((step, index) => (
        <View key={index} style={home.step}>
          {step.text.trim() ? <Text style={type.footnote} selectable>{step.text.trim()}</Text> : null}
          {step.tools.map((tool, toolIndex) => <Text key={toolIndex} style={type.footnote}>{humanizeName(tool)}</Text>)}
        </View>
      )) : null}
    </View>
  );
}

function CopyShare({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => { setCopied(false); }, [text]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <>
      <Button
        label={copied ? 'Copied' : 'Copy'} kind="ghost"
        small
        onPress={() => {
          Clipboard.setStringAsync(text).then(() => {
            setCopied(true);
          }, () => Alert.alert('Couldn’t Copy', 'Try selecting the text and copying it.'));
        }}
      />
      <Button label="Share" kind="ghost" small onPress={() => {
        void Share.share({ message: text }).catch(() => Alert.alert('Couldn’t Share', 'Try copying the text instead.'));
      }} />
    </>
  );
}

const home = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.page },
  header: { gap: 8, flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: 12 },
  side: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  clock: { marginLeft: 8, fontVariant: ['tabular-nums'] },
  content: { flexGrow: 1, paddingHorizontal: 20, paddingTop: 6, paddingBottom: 20, gap: 12 },
  tools: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stepsToggle: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44 },
  row: { minHeight: 44, flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' },
  editor: { flexGrow: 1, fontSize: 20, lineHeight: 28, minHeight: 140, maxHeight: 280, color: color.text, padding: 16, backgroundColor: color.card, borderRadius: 16, textAlignVertical: 'top' },
  dock: { paddingHorizontal: 20, paddingBottom: 10, paddingTop: 6, gap: 6, alignItems: 'stretch', borderTopWidth: StyleSheet.hairlineWidth, borderColor: color.hairline },
  source: { minHeight: 44, flexDirection: 'row', flexWrap: 'wrap', alignContent: 'center', gap: 8, alignItems: 'center', justifyContent: 'space-between' },
  transport: { flexDirection: 'row', gap: 12, alignItems: 'center' },
  record: { flex: 1 },
  button: { minHeight: 58, padding: 14, flexDirection: 'row', gap: 12, alignItems: 'center', justifyContent: 'center' },
  timer: { fontVariant: ['tabular-nums'] },
  status: { textAlign: 'center', minHeight: 18 },
  sessionRow: { flexWrap: 'wrap', flexDirection: 'row', alignItems: 'center', gap: 8 },
  turn: { gap: 8, opacity: 0.75 },
  steps: { gap: 6 },
  step: { gap: 2, paddingLeft: 17 },
  bubble: { alignSelf: 'flex-end', maxWidth: '85%', backgroundColor: color.raised, borderRadius: 16, borderBottomRightRadius: 4, paddingHorizontal: 12, paddingVertical: 6 },
});
