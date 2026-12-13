import { useContext, useEffect, useState, type ReactNode } from 'react';
import { Alert, Animated, Easing, Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Host, Image, ProgressView } from '@expo/ui/swift-ui';
import { tint } from '@expo/ui/swift-ui/modifiers';
import { isParakeetLanguage, normalizeLanguage } from '../languages';
import { transcriptionReady } from '../providers';
import type { useMobileApp } from '../useMobileApp';
import { ActionRow, Button, ReducedMotionContext, color, styles as kit, type } from './kit';
import type { SettingsPage } from './SettingsScreen';
import { useDictation } from './useDictation';

type App = ReturnType<typeof useMobileApp>;
type Step = 'welcome' | 'microphone' | 'model';

/**
 * First run, shown once while the microphone has never been asked for: what the app does, the microphone
 * prompt from an explicit tap, and an offer to download Parakeet when nothing can transcribe yet.
 * Every step can be skipped; Home and Settings cover anything left undone. `onDone` may name a Settings page to open.
 */
export function Onboarding({ app, onDone }: { app: App; onDone: (page?: SettingsPage) => void }) {
  const { readiness, requestMicrophone } = useDictation();
  const [step, setStep] = useState<Step>('welcome');
  const microphone = readiness?.microphone ?? 'undetermined';
  const { settings, localModel } = app;
  const configured = settings.transcriptionSource === 'on-device' ? localModel.kind === 'ready' : transcriptionReady(settings);
  // Only offer the download when it is the missing piece; an endpoint user or a model already on its way skips it.
  const offerModel = !configured && isParakeetLanguage(settings.language) && (localModel.kind === 'missing' || localModel.kind === 'error');
  const afterMicrophone = () => (offerModel ? setStep('model') : onDone());

  // Granting the prompt moves on by itself; a refusal stays to explain where the switch lives.
  useEffect(() => { if (step === 'microphone' && microphone === 'granted') afterMicrophone(); });

  const download = async () => {
    try {
      if (settings.transcriptionSource !== 'on-device') await app.saveSettings({ ...settings, transcriptionSource: 'on-device' });
      void app.installLocalModel(normalizeLanguage(settings.language));
    } catch (e) {
      Alert.alert('Download not started', e instanceof Error ? e.message : 'Try again from Settings.');
    }
  };

  return (
    <SafeAreaView style={s.screen}>
      <Reveal key={step}>
        {step === 'welcome' ? (
          <Page
            title="Write with your voice"
            body="Speak a draft here, or dictate into messages and notes with the Shuddhalekhan keyboard."
          >
            <Button label="Continue" kind="primary" wide onPress={() => setStep('microphone')} />
          </Page>
        ) : step === 'microphone' ? (
          <Page
            symbol="mic.fill"
            title={microphone === 'denied' ? 'Microphone access is off' : 'Microphone access'}
            body={microphone === 'denied'
              ? 'Turn on Microphone for Shuddhalekhan in iOS Settings. You can do this later too.'
              : 'The microphone turns on when you record or start a keyboard session. An orange dot appears while it’s in use.'}
          >
            {microphone === 'denied' ? (
              <>
                <Button label="Open iOS Settings" kind="primary" wide onPress={() => { void Linking.openSettings(); }} />
                <Button label="Not Now" kind="ghost" wide onPress={afterMicrophone} />
              </>
            ) : (
              // No skip before iOS asks: an unasked microphone is what brings this screen back.
              <Button label="Allow microphone" kind="primary" wide onPress={() => { void requestMicrophone(); }} />
            )}
          </Page>
        ) : (
          <ModelStep app={app} microphoneOff={microphone === 'denied'} onDownload={() => { void download(); }} onDone={onDone} />
        )}
      </Reveal>
    </SafeAreaView>
  );
}

function ModelStep({ app, microphoneOff, onDownload, onDone }: { app: App; microphoneOff: boolean; onDownload: () => void; onDone: (page?: SettingsPage) => void }) {
  const model = app.localModel;
  const ready = model.kind === 'ready' && !microphoneOff;
  const busy = app.phase !== 'idle';
  const fraction = model.kind === 'downloading' || model.kind === 'installing' ? model.fraction : null;
  const detail = model.kind === 'downloading' ? `Downloading, ${Math.round(model.fraction * 100)}%. Keep Shuddhalekhan open until it finishes; you can continue now.`
    : model.kind === 'installing' ? 'Preparing the model for this iPhone. The first time can take a few minutes.'
      : model.kind === 'ready' ? (microphoneOff
        ? 'Parakeet is ready. Turn on Microphone for Shuddhalekhan in iOS Settings to start dictating.'
        : 'Parakeet is ready. Dictation now works without a network.')
        : model.kind === 'error' ? model.message
          : 'Download Parakeet to transcribe privately on this iPhone, even without a connection. Or connect a speech provider you already use.';

  return (
    <Page
      symbol="arrow.down.circle"
      title={ready ? 'Setup complete' : model.kind === 'ready' ? 'Microphone access is off' : 'Choose how to dictate'}
      body={detail}
    >
      {fraction !== null ? (
        <Host matchContents={{ vertical: true }} colorScheme="dark">
          <ProgressView value={fraction} modifiers={[tint(color.blue)]} />
        </Host>
      ) : null}
      {ready ? <Button label="Start Dictating" kind="primary" wide onPress={() => onDone()} />
        : fraction !== null || model.kind === 'ready' ? <Button label="Continue" kind="secondary" wide onPress={() => onDone()} />
          : (
            <View style={kit.group}>
              <ActionRow title={model.kind === 'error' ? 'Retry download' : 'Download Parakeet'} detail="About 500 MB · Wi-Fi recommended" download disabled={busy} onPress={onDownload} />
              <ActionRow title="Use a speech provider" detail="Connect an API key or server" onPress={() => onDone('transcription')} />
            </View>
          )}
    </Page>
  );
}

function Page({ title, body, children, symbol }: { symbol?: Parameters<typeof Image>[0]['systemName']; title: string; body: string; children: ReactNode }) {
  // Scrolls only when large text sizes outgrow the screen.
  return (
    <ScrollView contentContainerStyle={s.page} alwaysBounceVertical={false}>
      <Text style={type.headline}>Shuddhalekhan</Text>
      <View style={s.copy}>
        {symbol ? <View accessibilityElementsHidden style={{ marginBottom: 12 }}>
          <Host style={{ width: 60, height: 60 }} colorScheme="dark"><Image systemName={symbol} size={54} color={color.blue} /></Host>
        </View> : <View style={s.wave} accessibilityElementsHidden>
          {[12, 25, 40, 22, 53, 81, 45, 27, 63, 94, 54, 30, 18, 38, 24, 10].map((height, i) => (
            <View key={height} style={{ height, width: 6, borderRadius: 3, backgroundColor: color.blue, opacity: 1 - Math.abs(i - 8) / 12 }} />
          ))}
        </View>}
        <Text style={type.largeTitle} accessibilityRole="header">{title}</Text>
        <Text style={[type.body, { color: color.muted }]}>{body}</Text>
      </View>
      <View style={s.actions}>{children}</View>
    </ScrollView>
  );
}

/** Each step arrives with a short rise and fade; under Reduce Motion it only fades. */
function Reveal({ children }: { children: ReactNode }) {
  const reduceMotion = useContext(ReducedMotionContext);
  const [shown] = useState(() => new Animated.Value(0));
  useEffect(() => {
    Animated.timing(shown, { toValue: 1, duration: reduceMotion ? 150 : 260, easing: Easing.out(Easing.exp), useNativeDriver: true }).start();
  }, [shown, reduceMotion]);
  const rise = reduceMotion ? [] : [{ translateY: shown.interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }];
  return <Animated.View style={[s.reveal, { opacity: shown, transform: rise }]}>{children}</Animated.View>;
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.page },
  reveal: { flex: 1 },
  page: { flexGrow: 1, paddingHorizontal: 24, paddingTop: 24, paddingBottom: 24, justifyContent: 'space-between' },
  copy: { flex: 1, justifyContent: 'center', gap: 14 },
  wave: { flexDirection: 'row', alignItems: 'center', gap: 6, marginVertical: 30 },
  actions: { gap: 8 },
});
