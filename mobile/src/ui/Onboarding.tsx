import { useContext, useEffect, useState, type ReactNode } from 'react';
import { Alert, Animated, Easing, Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Host, Image, ProgressView } from '@expo/ui/swift-ui';
import { accessibilityHidden, accessibilityLabel, tint } from '@expo/ui/swift-ui/modifiers';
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

  // Saving the source can take a moment; the other choices wait so a skip can't race the download.
  const [starting, setStarting] = useState(false);
  const download = async () => {
    setStarting(true);
    try {
      if (settings.transcriptionSource !== 'on-device') await app.saveSettings({ ...settings, transcriptionSource: 'on-device' });
      void app.installLocalModel(normalizeLanguage(settings.language));
    } catch (e) {
      Alert.alert('Download Didn’t Start', e instanceof Error ? e.message : 'Try again from Settings.');
    } finally {
      setStarting(false);
    }
  };
  // A failed download already switched the source to On This iPhone; switch back so Transcription opens on Speech Provider.
  const chooseProvider = async () => {
    if (settings.transcriptionSource === 'on-device' && localModel.kind !== 'ready') {
      await app.saveSettings({ ...settings, transcriptionSource: 'endpoint' }).catch(() => undefined);
    }
    onDone('transcription');
  };

  return (
    <SafeAreaView style={s.screen}>
      <Reveal key={step}>
        {step === 'welcome' ? (
          <Page
            symbol="waveform"
            title="Shuddhalekhan"
            body="Dictate a draft here or use the Shuddhalekhan keyboard in other apps."
          >
            <Button label="Continue" kind="primary" wide onPress={() => setStep('microphone')} />
          </Page>
        ) : step === 'microphone' ? (
          <Page
            symbol={microphone === 'denied' ? 'mic.slash' : 'mic.fill'}
            title={microphone === 'denied' ? 'Microphone Is Off' : 'Microphone'}
            body={microphone === 'denied'
              ? 'Turn on Microphone for Shuddhalekhan in iOS Settings.'
              : 'The microphone is on while you record and throughout a keyboard session.'}
          >
            {microphone === 'denied' ? (
              <>
                <Button label="Open iOS Settings" kind="primary" wide onPress={() => { void Linking.openSettings(); }} />
                <Button label="Not Now" kind="ghost" wide onPress={afterMicrophone} />
              </>
            ) : (
              // No skip before iOS asks: an unasked microphone is what brings this screen back.
              <Button label="Continue" kind="primary" wide onPress={() => { void requestMicrophone(); }} />
            )}
          </Page>
        ) : (
          <ModelStep app={app} starting={starting} microphoneOff={microphone === 'denied'} onDownload={() => { void download(); }} onDone={onDone} onProvider={() => { void chooseProvider(); }} />
        )}
      </Reveal>
    </SafeAreaView>
  );
}

function ModelStep({ app, starting, microphoneOff, onDownload, onDone, onProvider }: { app: App; starting: boolean; microphoneOff: boolean; onDownload: () => void; onProvider: () => void; onDone: (page?: SettingsPage) => void }) {
  const model = app.localModel;
  const ready = model.kind === 'ready' && !microphoneOff;
  const busy = app.phase !== 'idle' || starting;
  const fraction = model.kind === 'downloading' || model.kind === 'installing' ? model.fraction : null;
  const detail = model.kind === 'downloading' ? `${Math.round(model.fraction * 100)}% downloaded. Keep the app open until it finishes.`
    : model.kind === 'installing' ? 'This can take a few minutes.'
      : model.kind === 'ready' ? (microphoneOff
        ? 'Turn on Microphone for Shuddhalekhan in iOS Settings.'
        : 'Dictation works offline.')
        : model.kind === 'error' ? model.message
          : '';

  return (
    <Page
      symbol={ready ? 'checkmark.circle.fill' : model.kind === 'ready' ? 'mic.slash' : model.kind === 'downloading' || model.kind === 'installing' ? 'arrow.down.circle' : undefined}
      title={ready ? 'Parakeet Is Ready' : model.kind === 'ready' ? 'Microphone Is Off' : model.kind === 'downloading' ? 'Downloading Parakeet' : model.kind === 'installing' ? 'Preparing Parakeet' : 'Choose How to Dictate'}
      body={detail}
    >
      {fraction !== null ? (
        <Host matchContents={{ vertical: true }} colorScheme="dark">
          <ProgressView value={model.kind === 'downloading' ? model.fraction : null} modifiers={[tint(color.blue), model.kind === 'downloading' ? accessibilityLabel('Download progress') : accessibilityHidden(true)]} />
        </Host>
      ) : null}
      {ready ? <Button label="Done" kind="primary" wide onPress={() => onDone()} />
        : fraction !== null || model.kind === 'ready' ? <Button label="Continue" kind="secondary" wide onPress={() => onDone()} />
          : (
            <>
              <View style={kit.group}>
                <ActionRow title={model.kind === 'error' ? 'Retry Download' : 'Download Parakeet'} detail="Offline dictation · about 500 MB" download disabled={busy} onPress={onDownload} />
                <ActionRow title="Use a Speech Provider" detail="An API key or your own server" disabled={starting} onPress={onProvider} />
              </View>
              <Button label="Not Now" kind="ghost" disabled={starting} onPress={() => onDone()} />
            </>
          )}
    </Page>
  );
}

function Page({ title, body, children, symbol }: { symbol?: Parameters<typeof Image>[0]['systemName']; title: string; body: string; children: ReactNode }) {
  // Scrolls only when large text sizes outgrow the screen.
  return (
    <ScrollView contentContainerStyle={s.page} alwaysBounceVertical={false}>
      <View style={s.copy}>
        {symbol ? (
          <View accessibilityElementsHidden style={{ marginBottom: 12 }}>
            <Host style={{ width: 60, height: 60 }} colorScheme="dark"><Image systemName={symbol} size={54} color={color.blue} /></Host>
          </View>
        ) : null}
        <Text style={type.largeTitle} accessibilityRole="header">{title}</Text>
        {body ? <Text style={[type.body, { color: color.muted }]}>{body}</Text> : null}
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
  actions: { gap: 8 },
});
