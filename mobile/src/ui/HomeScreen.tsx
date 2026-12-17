import { useContext, useEffect, useEffectEvent, useRef, useState } from 'react';
import * as Clipboard from 'expo-clipboard';
import { AccessibilityInfo, ActivityIndicator, Alert, Animated, Keyboard, KeyboardAvoidingView, Linking, TextInput, Easing, Pressable, ScrollView, type ScrollViewInstance, Share, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { humanizeName } from '@shuddhalekhan/shared/mcp';
import { styleLabel, vocabularySummary } from '../dictation-preferences';
import { isParakeetLanguage, languageLabel } from '../languages';
import { agentCredentialsReady, transcriptionProviders, transcriptionReady } from '../providers';
import type { useMobileApp } from '../useMobileApp';
import type { AgentStep } from '@shuddhalekhan/shared/agent-loop';
import { ActionRow, Button, Card, ReducedMotionContext, color, styles as kit, type } from './kit';
import { Markdown } from './Markdown';
import { useDictation } from './useDictation';
import type { SettingsPage } from './SettingsScreen';

type App = ReturnType<typeof useMobileApp>;
type Intent = App['intent'];

const busyLabel: Partial<Record<App['phase'], string>> = {
  loading: 'Loading settings…',
  requestingPermission: 'Waiting for microphone permission…',
  transcribing: 'Transcribing…',
  running: 'Agent is working…',
  awaitingApproval: 'Waiting for your approval…',
};
// Statuses that only restate "nothing is happening" stay off screen.
const restStatus = new Set(['Ready to record.', 'Done.']);

export function HomeScreen({ app, picked, setPicked, onOpenSettings, onReviewApproval }: { app: App; picked: Intent; setPicked: (intent: Intent) => void; onOpenSettings: (page?: SettingsPage) => void; onReviewApproval: () => void }) {
  const { settings, phase, transcript, response, status, error } = app;
  const { preferences, readiness } = useDictation();
  const [editing, setEditing] = useState(false);
  const scroll = useRef<ScrollViewInstance>(null);
  useEffect(() => {
    if (phase !== 'idle') { Keyboard.dismiss(); setEditing(false); }
    scroll.current?.scrollTo({ y: 0, animated: false });
  }, [phase, picked]);
  const idle = phase === 'idle';
  // While a run is in flight the hook's intent is the truth; the picker only matters at rest.
  const intent: Intent = idle ? (settings.agentEnabled ? picked : 'dictation') : app.intent;
  const onDevice = settings.transcriptionSource === 'on-device';
  const configured = onDevice ? app.localModel.kind === 'ready' : transcriptionReady(settings);
  const canRetry = idle && settings.agentEnabled && transcript.trim() !== '';
  const agentReady = settings.agentProvider === 'chatgpt'
    ? app.chatgpt.status === 'signed-in' && app.chatgpt.planUsage
    : agentCredentialsReady(settings);
  const denied = readiness?.microphone === 'denied';
  const source = onDevice ? 'On this iPhone' : transcriptionProviders.find(p => p.value === settings.transcriptionProvider)?.label;
  const writing = intent === 'dictation';
  const hasAnswer = app.intent === 'agent' && !!(transcript || response || app.turns.length);
  const line = (status && !restStatus.has(status) ? status : '') || busyLabel[phase] || '';
  // iOS ignores accessibilityLiveRegion, so VoiceOver hears changes only when announced. One announcement per
  // change (an error wins), and none for what was already on screen when Home mounted.
  // "Done." stays off screen but is still spoken, so a finished run is never silent. Nothing is spoken while
  // the microphone is opening or recording: it would hear it, and the button already says what is happening.
  const micOpen = phase === 'requestingPermission' || phase === 'recording';
  const spoken = micOpen ? '' : error || line || (status === 'Done.' ? status : '');
  const mounted = useRef(false);
  useEffect(() => {
    if (mounted.current && spoken) AccessibilityInfo.announceForAccessibility(spoken);
    mounted.current = true;
  }, [spoken]);

  return (
    <SafeAreaView style={home.screen}>
      <View style={home.header}>
        <Text style={[type.headline, { flexShrink: 1 }]}>Shuddhalekhan</Text>
        {editing && app.keyboardSession.active ? <Button label="Stop session" kind="destructive" small onPress={() => { void app.stopKeyboardSession(); }} /> : null}
        <Button label={editing ? 'Done' : 'Settings'} kind={editing ? 'primary' : 'ghost'}
          onPress={editing ? Keyboard.dismiss : () => onOpenSettings()} disabled={!idle} />
      </View>
      {settings.agentEnabled ? (
        <View style={home.modes}>
          {(['dictation', 'agent'] as const).map(value => (
            <Pressable key={value} accessibilityRole="tab" accessibilityState={{ selected: intent === value, disabled: !idle || editing }}
              disabled={!idle || editing} onPress={() => setPicked(value)}
              style={[home.mode, intent === value && { backgroundColor: '#454548' }]}>
              <Text style={[type.footnote, { fontWeight: '600', color: intent === value ? color.text : color.muted }]}>
                {value === 'dictation' ? 'Dictation' : 'Agent'}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <ScrollView ref={scroll} keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled" contentContainerStyle={home.content}>
          {error ? (
            <Card>
              <Text style={[type.body, { color: color.red }]} selectable accessibilityRole="alert">{error}</Text>
              {phase !== 'loading' ? <Button label="Dismiss" kind="ghost" small onPress={app.dismissError} /> : (
                <Button label="Reset Saved Settings" kind="destructive" small onPress={() => Alert.alert(
                  'Reset saved settings?',
                  'This removes your saved provider settings, API keys, and MCP configuration. You will need to enter them again.',
                  [{ text: 'Cancel', style: 'cancel' }, { text: 'Reset Settings', style: 'destructive', onPress: () => { void app.resetSettings(); } }],
                )} />
              )}
            </Card>
          ) : null}

          {app.activityNotice ? <Text style={type.footnote} accessibilityLiveRegion="polite">{app.activityNotice}</Text> : null}

          {app.approval ? (
            <Card agent>
              <Text style={type.headline}>{humanizeName(app.approval.toolName)}</Text>
              <Text style={type.footnote}>From {app.approval.serverName}</Text>
              <Button label="Review Request" kind="agent" wide onPress={onReviewApproval} />
            </Card>
          ) : null}

          {writing ? (
            <>
              <View style={home.row}>
                <Text style={type.title} accessibilityRole="header">Draft</Text>
                {idle && !editing && app.draft ? <Button label="Clear" kind="destructive" onPress={() =>
                  Alert.alert('Clear this draft?', 'This removes all the text in your draft.', [
                    { text: 'Cancel', style: 'cancel' },
                    { text: 'Clear', style: 'destructive', onPress: () => app.editDraft('') },
                  ])} /> : null}
              </View>
              {idle ? (
                <View style={home.tools}>
                  <Button small kind="ghost" label={preferences ? `Style: ${styleLabel(preferences.style)}` : 'Writing style'} onPress={() => { Keyboard.dismiss(); onOpenSettings('style'); }} />
                  <Button small kind="ghost" label={preferences ? `Vocabulary: ${vocabularySummary(preferences)}` : 'Vocabulary'} onPress={() => { Keyboard.dismiss(); onOpenSettings('vocabulary'); }} />
                </View>
              ) : null}
              <TextInput
                accessibilityLabel="Dictation draft" multiline scrollEnabled
                placeholder={phase === 'recording' ? 'Listening…' : idle && configured && !denied && !editing ? 'Tap to type or dictate below.' : 'Type your draft here.'}
                placeholderTextColor={color.muted} selectionColor={color.blue}
                keyboardAppearance="dark" editable={idle} value={app.draft} onChangeText={app.editDraft}
                onFocus={() => setEditing(true)} onBlur={() => setEditing(false)} style={home.editor}
              />
              {idle && app.draft.trim() ? (
                <View style={kit.buttons}>
                  <CopyShare text={app.draft} />
                  {settings.agentEnabled ? <Button label={agentReady ? 'Send to Agent' : 'Set up Agent Mode'} small kind="agent" onPress={agentReady ? app.sendDraft : () => onOpenSettings('agent')} /> : null}
                  {app.draftBeforeTake !== null ? (
                    <Button label="Undo take" small onPress={() => {
                      if (app.draftBeforeTake !== null) app.editDraft(app.draftBeforeTake);
                    }} />
                  ) : null}
                </View>
              ) : null}
              {idle && !editing && app.draft.trim() ? <Text style={type.footnote}>Copy or share before closing the app. Each take starts a new line.</Text> : null}
            </>
          ) : hasAnswer ? (
            <Card agent>
              <Text style={[type.caption, { color: color.vermilion }]} accessibilityRole="header">Agent</Text>
              {app.turns.map((turn, index) => (
                <View key={index} style={home.turn}>
                  <Bubble text={turn.command} />
                  <Markdown>{turn.response}</Markdown>
                </View>
              ))}
              {transcript ? <Bubble text={transcript} /> : null}
              {response ? <Steps steps={app.steps} /> : null}
              {response ? <Markdown>{response}</Markdown> : null}
              <View style={kit.buttons}>
                <CopyShare text={response || transcript} />
                {canRetry && agentReady && !response ? <Button label="Send Again" small kind="agent" onPress={app.retryAgent} /> : null}
              </View>
              {app.canReply ? <Text style={type.caption}>Record a reply to continue, or clear the conversation to start over.</Text> : null}
            </Card>
          ) : idle ? (
            <View style={home.empty}>
              <Text style={type.largeTitle}>Ask your agent</Text>
              <Text style={type.body}>{denied ? 'Allow microphone access to record a command.'
                : !configured ? 'Set up transcription to turn your voice into a command.'
                  : !agentReady ? 'Connect your agent provider to send commands.'
                    : 'Tap Ask agent, speak, then tap Stop and send.'}</Text>
            </View>
          ) : null}
          {!writing && idle && hasAnswer ? <Button label="Clear conversation" kind="ghost" onPress={app.clearResults} /> : null}
          {idle && !editing && writing && !app.keyboardSession.active ? (
            <KeyboardSession app={app} minutes={preferences?.sessionMinutes ?? 10} onSetUp={() => onOpenSettings('keyboard')} />
          ) : null}
        </ScrollView>
        <View style={home.dock}>
          {idle && !editing && !denied && !configured ? (
            <Text style={type.footnote}>{onDevice ? localModelHint(app.localModel) : 'Choose on-device speech or connect a speech provider.'}</Text>
          ) : null}
          {app.keyboardSession.active && idle && !editing ? <KeyboardSession app={app} minutes={preferences?.sessionMinutes ?? 10} onSetUp={() => onOpenSettings('keyboard')} /> : null}
          {line && !error ? <Text style={[type.footnote, home.status]} accessibilityLiveRegion="polite">{line}</Text> : null}
          {idle && configured && !denied && !editing ? (
            <Pressable accessibilityRole="button" accessibilityLabel={`Transcription, ${languageLabel(settings.language)}, ${source}`} onPress={() => onOpenSettings('transcription')} style={({ pressed }) => [home.source, pressed && { opacity: 0.55 }]}>
              <Text style={type.footnote}>{languageLabel(settings.language)} · {source}</Text>
              <Text style={[type.footnote, { color: color.blue }]}>Change</Text>
            </Pressable>
          ) : null}
          {idle && (!configured || denied) ? (
            <Button label={denied ? 'Allow microphone in Settings' : 'Set up transcription'} wide kind="primary" onPress={() => denied ? void Linking.openSettings() : onOpenSettings('transcription')} />
          ) : idle && !writing && !agentReady ? (
            <Button label="Set up Agent Mode" wide kind="primary" onPress={() => onOpenSettings('agent')} />
          ) : <RecordControl app={app} intent={intent} configured={configured} />}
        </View>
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
function RecordControl({ app, intent, configured }: { app: App; intent: Intent; configured: boolean }) {
  const reduceMotion = useContext(ReducedMotionContext);
  const { phase } = app;
  const agent = intent === 'agent';
  const tint = agent ? color.vermilion : color.blue;
  const shape = { borderRadius: 17 };
  const recording = phase === 'recording';
  const busy = !recording && phase !== 'idle' && phase !== 'loading';
  const mode = recording ? 'recording' : busy ? 'busy' : 'idle';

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
  const off = !recording && (phase !== 'idle' || !configured || app.keyboardSession.busy || app.keyboardSession.starting);
  const limit = app.recordingLimit;
  const m = Math.floor(app.elapsedSeconds / 60);
  const s = String(app.elapsedSeconds % 60).padStart(2, '0');
  // Switch from elapsed time to a countdown before the provider stops the take.
  const left = limit - app.elapsedSeconds;
  const ending = left <= 10;

  return (
    <View style={home.transport}>
      {recording || busy ? <Button label="Cancel" onPress={app.cancel} /> : null}
      <View style={home.record}>
        {recording ? <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, shape, { backgroundColor: tint }, halo]} /> : null}
        <Animated.View style={{ width: '100%', transform: [{ scale }] }}>
          <Pressable
            // A press acts as what it was when the finger landed: holding Stop through an auto-stop must not start a recording.
            onPress={() => {
              const landed = pressedWhileRecording.current;
              pressedWhileRecording.current = null;
              if (landed !== null && landed !== recording) return;
              void (recording ? app.stopRecording() : app.startRecording(intent));
            }}
            // Touch start, not press-in: press-in fires again when a held finger slides back over the button.
            onTouchStart={() => { pressedWhileRecording.current = recording; }}
            onPressIn={() => pressTo(0.94)}
            onPressOut={() => pressTo(1)}
            disabled={off}
            accessibilityRole="button"
            accessibilityLabel={recording ? (agent ? 'Stop and send to agent' : 'Stop and transcribe')
              : busy ? busyLabel[phase] : agent ? 'Record agent command' : 'Start dictation'}
            accessibilityValue={recording ? { text: ending ? `Stops in ${Math.max(0, left)} seconds` : `${m} minutes ${s} seconds` } : undefined}
            accessibilityHint={recording || busy ? undefined
              : `Records up to ${limit % 60 === 0 ? `${limit / 60} minutes` : `${limit} seconds`}${app.keyboardSession.active ? ' and ends the keyboard session' : ''}`}
            accessibilityState={{ disabled: off, busy }}
            style={({ pressed }) => [home.button, shape, { backgroundColor: busy ? color.raised : recording ? '#C62C31' : agent ? '#AD3F27' : color.primary, opacity: pressed || (off && !busy) ? 0.55 : 1 }]}
          >
            {recording ? <View style={home.stopGlyph} />
              : busy ? <ActivityIndicator color={tint} />
                : <VoiceMark />}
            <Text style={[type.headline, { color: busy ? tint : color.onSignal, flexShrink: 1 }]}>
              {recording ? agent ? 'Stop and send' : 'Stop' : busy ? busyLabel[phase] : agent ? app.canReply ? 'Record reply' : 'Ask agent' : app.draft ? 'Add a take' : 'Dictate'}
            </Text>
            {recording ? <Text style={[type.headline, home.timer, { color: color.onSignal, flexShrink: 1 }]}>{ending ? `Stops in ${Math.max(0, left)} s` : `${m}:${s}`}</Text> : null}
          </Pressable>
        </Animated.View>
      </View>
    </View>
  );
}

function VoiceMark() {
  return (
    <View style={home.mark} accessibilityElementsHidden>
      {[8, 17, 26, 13, 21, 9].map(height => <View key={height} style={{ height, width: 3, borderRadius: 2, backgroundColor: color.onSignal }} />)}
    </View>
  );
}

// Native owns the session; this only starts, shows, and stops it. The countdown keeps the open mic obvious.
function KeyboardSession({ app, minutes, onSetUp }: { app: App; minutes: number; onSetUp: () => void }) {
  const session = app.keyboardSession;

  if (!session.available) return null;
  if (session.active) {
    const m = Math.floor(session.remainingSeconds / 60);
    const s = String(session.remainingSeconds % 60).padStart(2, '0');
    return (
      <Card>
        <View style={home.sessionRow}>
          <View style={{ flexGrow: 1, flexBasis: 135, gap: 2 }}>
            <Text style={type.headline} accessibilityRole="header">Keyboard session on</Text>
            <Text style={type.footnote}>
              {session.remainingSeconds === 0 && session.busy ? 'Finishing this utterance…' : 'Mic on. Switch apps to dictate. Recording here ends the session.'}
            </Text>
          </View>
          <Text style={[type.title, home.timer, { color: session.remainingSeconds <= 60 ? color.ochre : color.blue }]} accessibilityLabel={`${m} minutes ${s} seconds left`}>
            {m}:{s}
          </Text>
          <Button label="Stop" kind="destructive" small onPress={() => { void app.stopKeyboardSession(); }} />
        </View>
      </Card>
    );
  }
  const supported = isParakeetLanguage(app.settings.language);
  const ready = supported && app.localModel.kind === 'ready';
  const detail = session.endedReason ? `Last session ended: ${session.endedReason}`
    : app.preparingModel ? 'Preparing speech recognition…'
      : ready ? `Dictate in other apps for ${minutes} minutes.`
        : supported ? 'Needs the on-device Parakeet model.'
          : `Parakeet doesn't support ${languageLabel(app.settings.language)}.`;
  if (!ready) return (
    <View style={kit.group}>
      <ActionRow title="Set up keyboard" detail={detail} onPress={onSetUp} disabled={app.phase !== 'idle'} />
    </View>
  );
  return (
    <View style={home.sessionRow}>
      <View style={[kit.group, { flexGrow: 1, flexBasis: 160 }]}>
        <ActionRow title="Keyboard session" detail={detail} onPress={onSetUp} disabled={session.starting} />
      </View>
      <Button
        label={session.starting ? 'Starting…' : 'Start'}
        kind="secondary"
        small
        disabled={session.starting || app.phase !== 'idle'}
        onPress={() => {
          app.startKeyboardSession().catch((e: unknown) => Alert.alert('Keyboard session', e instanceof Error ? e.message : 'Could not start the session.'));
        }}
      />
    </View>
  );
}

function localModelHint(model: App['localModel']): string {
  switch (model.kind) {
    case 'checking': return 'Checking the installed on-device model…';
    case 'ready': return '';
    case 'downloading': return `Downloading (${Math.round(model.fraction * 100)}%). You can record once it's ready.`;
    case 'installing': return 'Preparing the model for this iPhone. The first time can take a few minutes.';
    case 'unavailable': return 'Install the updated app to use on-device Parakeet, or switch to an endpoint.';
    case 'error': return "The model couldn't be installed. Retry in Settings.";
    case 'missing': return 'Download Parakeet for your language (about 0.5 GB) to record on this iPhone.';
  }
}

/** A spoken Agent command, shown as the user's side of the conversation. */
function Bubble({ text }: { text: string }) {
  return (
    <View style={home.bubble} accessibilityLabel={`You said: ${text}`}>
      <Text style={type.body} selectable>{text}</Text>
    </View>
  );
}

/** What the agent said and which tools it called on the way to the answer, folded until tapped. */
function Steps({ steps }: { steps: AgentStep[] }) {
  const [open, setOpen] = useState(false);
  if (steps.length === 0) return null;
  const tools = [...new Set(steps.flatMap(step => step.tools))].map(humanizeName);
  return (
    <View style={home.steps}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}>
        <Text style={type.caption}>
          {open ? '▾' : '▸'} {steps.length === 1 ? '1 step' : `${steps.length} steps`}{tools.length > 0 ? ` · ${tools.join(', ')}` : ''}
        </Text>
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
          }, () => Alert.alert('Could not copy', 'Try selecting the text and copying it.'));
        }}
      />
      <Button label="Share" kind="ghost" small onPress={() => {
        void Share.share({ message: text }).catch(() => Alert.alert('Could not share', 'Try copying the text instead.'));
      }} />
    </>
  );
}

const home = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.page },
  header: { gap: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingTop: 8, paddingBottom: 4 },
  content: { flexGrow: 1, padding: 20, gap: 10 },
  tools: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -12 },
  row: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  empty: { flex: 1, justifyContent: 'center', gap: 12 },
  editor: { flexGrow: 1, fontSize: 20, lineHeight: 28, minHeight: 140, maxHeight: 280, color: color.text, padding: 16, backgroundColor: color.card, borderRadius: 16, textAlignVertical: 'top' },
  dock: { paddingHorizontal: 20, paddingBottom: 10, paddingTop: 6, gap: 6, alignItems: 'stretch', borderTopWidth: StyleSheet.hairlineWidth, borderColor: color.hairline },
  source: { minHeight: 44, flexDirection: 'row', flexWrap: 'wrap', alignContent: 'center', gap: 8, alignItems: 'center', justifyContent: 'space-between' },
  mark: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  modes: { marginHorizontal: 20, marginVertical: 6, flexDirection: 'row', padding: 3, backgroundColor: color.card, borderRadius: 12 },
  mode: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 44, borderRadius: 9 },
  transport: { flexDirection: 'row', gap: 12, alignItems: 'center' },
  record: { flex: 1 },
  button: { minHeight: 58, padding: 14, flexDirection: 'row', gap: 12, alignItems: 'center', justifyContent: 'center' },
  stopGlyph: { width: 18, height: 18, borderRadius: 4, backgroundColor: color.onSignal },
  timer: { fontVariant: ['tabular-nums'] },
  status: { textAlign: 'center', minHeight: 18 },
  sessionRow: { flexWrap: 'wrap', flexDirection: 'row', alignItems: 'center', gap: 8 },
  turn: { gap: 8, opacity: 0.75 },
  steps: { gap: 6 },
  step: { gap: 2, backgroundColor: color.raised, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 },
  bubble: { alignSelf: 'flex-end', maxWidth: '85%', backgroundColor: color.raised, borderRadius: 16, borderBottomRightRadius: 4, paddingHorizontal: 12, paddingVertical: 6 },
});
