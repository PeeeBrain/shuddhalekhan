import type { RecordingCue } from '@shuddhalekhan/shared/recording-cue';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, AppState, Linking, Platform } from 'react-native';
import { AudioModule, AudioQuality, IOSOutputFormat, RecordingPresets, setAudioModeAsync, useAudioRecorder, type RecordingOptions, type RecordingStatus } from 'expo-audio';
import { fetch } from 'expo/fetch';
import { File } from 'expo-file-system';
import { MobileController, RecordingInterruptedError, type Recorder, type RecordingIntent } from './controller';
import { chatGptAuth, loadSettings, saveSettings } from './native-settings';
import { localModelKey, transcribeOnDevice, useOnDeviceModel } from './on-device';
import { signGoogleJwt } from './native-google-auth';
import { useKeyboardSession } from './useKeyboardSession';
import { getDictationPreferences } from './dictation-preferences';
import { checkedLocalLanguage, speech } from './native-speech';
import { agentCredentialsReady, recordingLimits, type RecordingFormat } from './providers';
import { isParakeetLanguage, languageLabel } from './languages';
import { agentActivity, onAgentApprovalAction, onAgentRunStopped } from './native-agent-activity';

class RecordingBusyError extends Error {
  constructor() { super('Finish the current recording or stop the keyboard session first.'); }
}

// Both are 16 kHz mono. AAC-LC at 48 kbps is about 6 KB a second against WAV's 32 KB, and iOS encodes it while recording. In recognition tests 48 kbps matched WAV and 24 kbps did not.
const recordingOptions: Record<RecordingFormat, RecordingOptions> = {
  wav: {
    ...RecordingPresets.HIGH_QUALITY,
    fileName: 'shuddhalekhan-recording',
    extension: '.wav', sampleRate: 16000, numberOfChannels: 1, bitRate: 256000, isMeteringEnabled: true,
    ios: { extension: '.wav', outputFormat: IOSOutputFormat.LINEARPCM, audioQuality: AudioQuality.HIGH,
      linearPCMBitDepth: 16, linearPCMIsBigEndian: false, linearPCMIsFloat: false },
  },
  m4a: {
    ...RecordingPresets.HIGH_QUALITY,
    fileName: 'shuddhalekhan-recording',
    extension: '.m4a', sampleRate: 16000, numberOfChannels: 1, bitRate: 48000, isMeteringEnabled: true,
    ios: { extension: '.m4a', outputFormat: IOSOutputFormat.MPEG4AAC, audioQuality: AudioQuality.HIGH },
  },
};
// An M4A with no speech is a few hundred bytes of container; 1 KB is about a tenth of a second of speech.
const emptyM4aBytes = 1_024;
const keyboardSessionLink = /^shuddhalekhan:\/\/keyboard-session(?:[/?#]|$)/;
// iOS delivers an opening link before the app is active; the session needs the foreground for audio and the pasteboard.
// Leaving before activation drops the link rather than starting a session on a later, unrelated open.
const whenActive = () => new Promise<boolean>(resolve => {
  if (AppState.currentState === 'active') return resolve(true);
  const subscription = AppState.addEventListener('change', next => {
    if (next === 'inactive') return;
    subscription.remove();
    resolve(next === 'active');
  });
});

async function playRecordingCue(cue: RecordingCue, signal: AbortSignal) {
  if (signal.aborted) return;
  const cancel = () => { void speech?.cancelForegroundRecordingCue?.().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try { return await speech?.playForegroundRecordingCue?.(cue); }
  catch { /* Sound must never fail a recording. */ }
  finally { signal.removeEventListener('abort', cancel); }
}

export function useMobileApp() {
  const controllerRef = useRef<MobileController | null>(null);
  const recorder = useAudioRecorder(recordingOptions.wav, status => {
    if (status.hasError || status.mediaServicesDidReset) {
      controllerRef.current?.recordingInterrupted(status.hasError && !status.mediaServicesDidReset);
    }
  });
  const [controller] = useState(() => {
    let prepared = false;
    let ownsAudio = false;
    let recordingFile: File | null = null;
    // The container of the prepared recorder; the size check depends on it.
    let preparedFormat: RecordingFormat = 'wav';
    const closeRecorder = async (signal: AbortSignal) => {
      // Expo resolves stop() before AVAudioRecorder's delegate reports whether the file closed successfully.
      const result = Promise.withResolvers<RecordingStatus | undefined>();
      const subscription = recorder.addListener('recordingStatusUpdate', status => {
        if (status.isFinished) result.resolve(status);
      });
      const cancel = () => result.resolve(undefined);
      signal.addEventListener('abort', cancel, { once: true });
      const deadline = setTimeout(cancel, 2_000);
      try {
        await recorder.stop();
        prepared = false;
        if (await speech?.getForegroundRecordingInterrupted?.()) throw new RecordingInterruptedError();
        const closed = await result.promise;
        signal.throwIfAborted();
        if (closed?.mediaServicesDidReset) throw new RecordingInterruptedError();
        if (!closed || closed.hasError) throw new Error();
      } finally {
        clearTimeout(deadline);
        signal.removeEventListener('abort', cancel);
        subscription.remove();
      }
    };
    const prepareRecorder = async (format: RecordingFormat): Promise<RecordingFormat> => {
      let used = format;
      try { await recorder.prepareToRecordAsync(recordingOptions[format]); }
      catch (error) {
        if (format === 'wav') throw error;
        // A device that cannot prepare the AAC encoder records WAV, before the user speaks.
        used = 'wav';
        await recorder.prepareToRecordAsync(recordingOptions.wav);
      }
      prepared = true;
      preparedFormat = used;
      recordingFile = recorder.uri ? new File(recorder.uri) : null;
      return used;
    };
    const nativeRecorder: Recorder = {
      playCue: async (cue, signal) => { await playRecordingCue(cue, signal); },
      async requestPermission() {
        if (Platform.OS !== 'ios') throw new Error('Recording works only on iOS.');
        try { return (await AudioModule.requestRecordingPermissionsAsync()).granted; }
        catch { throw new Error('Could not request microphone access. Check iOS permissions.'); }
      },
      async start(signal, format) {
        signal.throwIfAborted();
        try {
          // Release preview and watch for interruptions before opening the recorder.
          const preparing = await speech?.beginForegroundRecording?.();
          if (preparing === false) throw new RecordingBusyError();
          ownsAudio = true;
          signal.throwIfAborted();
          await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true, shouldPlayInBackground: false });
          signal.throwIfAborted();
          let used = await prepareRecorder(format);
          const soundsEnabled = await speech?.getRecordingSounds?.().catch(() => false);
          signal.throwIfAborted();
          if (soundsEnabled && speech?.playForegroundRecordingCue) {
            // Verify actual capture, then discard the probe so the user's file starts after the cue.
            recorder.record();
            if (!recorder.isRecording) throw new Error();
            await closeRecorder(signal);
            if (recordingFile?.exists) recordingFile.delete();
            used = await prepareRecorder(used);
            signal.throwIfAborted();
            const canStart = await playRecordingCue('start', signal);
            signal.throwIfAborted();
            if (canStart === false) throw new RecordingInterruptedError();
          }
          if (AppState.currentState === 'background') throw new RecordingInterruptedError();
          recorder.record();
          if (await speech?.getForegroundRecordingInterrupted?.()) throw new RecordingInterruptedError();
          if (!recorder.isRecording) throw new Error();
          return used;
        } catch (error) {
          if (signal.aborted || error instanceof RecordingInterruptedError || error instanceof RecordingBusyError) throw error;
          const interrupted = await speech?.cancelForegroundRecordingCue?.().catch(() => false);
          if (interrupted || AppState.currentState === 'background') throw new RecordingInterruptedError();
          // Native error causes can include local recording paths; keep the UI error bounded.
          // oxlint-disable-next-line preserve-caught-error
          throw new Error('Could not start recording. Check microphone permissions and audio input.');
        }
      },
      async stop(onClosed, signal) {
        try {
          const wasRecording = recorder.isRecording;
          await closeRecorder(signal);
          if (!wasRecording) throw new RecordingInterruptedError();
          onClosed();
          if (!recorder.uri) throw new Error();
          recordingFile = new File(recorder.uri);
          if (!recordingFile.exists || recordingFile.size <= (preparedFormat === 'wav' ? 44 : emptyM4aBytes)) throw new Error();
          if (recordingFile.size > recordingLimits['on-device'].maxBytes) throw new Error('Recording is too large. Keep it under five minutes.');
          return recordingFile;
        } catch (error) {
          if (signal.aborted || error instanceof RecordingInterruptedError) throw error;
          // oxlint-disable-next-line preserve-caught-error
          throw new Error('Could not read the recording. Record again and speak for at least a second.');
        }
      },
      async discard() {
        await speech?.cancelForegroundRecordingCue?.().catch(() => {});
        try {
          if (prepared) { await recorder.stop(); prepared = false; }
        } finally {
          try {
            if (recordingFile?.exists) recordingFile.delete();
            recordingFile = null;
          } finally {
            if (ownsAudio) {
              ownsAudio = false;
              try { await setAudioModeAsync({ allowsRecording: false, shouldPlayInBackground: false }); }
              finally { await speech?.releaseForegroundRecording?.(); }
            }
          }
        }
      },
    };
    return new MobileController({ recorder: nativeRecorder, fetch, loadSettings, saveSettings, signGoogleJwt, activity: agentActivity, chatgpt: chatGptAuth,
      getDictationPreferences,
      formatDictation: (text, preferences, language) =>
        speech?.formatDictation?.(text, JSON.stringify(preferences), language) ?? Promise.resolve(text),
      transcribeOnDevice: async (signal, language) => {
        if (!recordingFile?.exists) throw new Error('The recording file is unavailable. Record again.');
        return transcribeOnDevice(recordingFile.uri, signal, language);
      },
    });
  });
  const { keyboardSession, startKeyboardSession, stopKeyboardSession } = useKeyboardSession(controller.handleKeyboardSession);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const chatgpt = useSyncExternalStore(chatGptAuth.subscribe, chatGptAuth.getSnapshot);
  const { localModels, installLocalModel, preparingModel } = useOnDeviceModel(
    state.phase !== 'loading' && state.settings.transcriptionSource === 'on-device' ? state.settings.language : null,
  );
  const [now, setNow] = useState(Date.now);
  const [controlDictationOpenCount, setControlDictationOpenCount] = useState(0);
  const uncopiedSystemDictation = useRef<string | null>(null);
  const systemDictationRead = useRef<Promise<void> | null>(null);
  useEffect(() => {
    if (state.phase !== 'idle') return;
    let mounted = true;
    const present = async () => {
      if (AppState.currentState !== 'active') return;
      if (uncopiedSystemDictation.current === null && speech?.consumeSystemDictation) {
        systemDictationRead.current ??= speech.consumeSystemDictation().then(text => {
          if (text !== null) uncopiedSystemDictation.current = text;
        }).catch(() => {}).finally(() => { systemDictationRead.current = null; });
        await systemDictationRead.current;
      }
      const text = uncopiedSystemDictation.current;
      if (mounted && text && controller.showSystemDictation(text)) uncopiedSystemDictation.current = null;
    };
    void present();
    const subscription = AppState.addEventListener('change', next => { if (next === 'active') void present(); });
    return () => { mounted = false; subscription.remove(); };
  }, [controller, state.phase]);

  const startSession = async () => {
    if (controller.getSnapshot().phase !== 'idle') throw new Error('Finish the current command first.');
    const settings = controller.getSnapshot().settings;
    // Agent readiness is fixed for the session; a cold launch from the keyboard must not read sign-in before it loads.
    await startKeyboardSession(settings.language, async () => {
      await chatGptAuth.initialize();
      return settings.agentEnabled && agentActivity !== undefined &&
        (settings.agentProvider === 'chatgpt' ? chatGptAuth.getSnapshot().status === 'signed-in' && chatGptAuth.getSnapshot().planUsage :
          agentCredentialsReady(settings));
    });
  };
  // Links arrive in a mount-time listener; it calls the latest start, not the first render's.
  // The session Live Activity opens the same link, so a live session is left alone.
  const startFromLink = async () => { if (!keyboardSession.active) await startSession(); };
  const startSessionRef = useRef(startFromLink);
  useEffect(() => { startSessionRef.current = startFromLink; });

  useEffect(() => {
    controllerRef.current = controller;
    void controller.initialize();
    void chatGptAuth.initialize();
    let mounted = true;
    const handleControl = async () => {
      if (!speech?.consumeControlDictation || AppState.currentState !== 'active') return;
      await controller.initialize();
      if (!mounted || AppState.currentState !== 'active' || !await speech.consumeControlDictation()) return;
      setControlDictationOpenCount(count => count + 1);
      const state = controller.getSnapshot();
      if (state.phase !== 'idle') return;
      if ((await speech.getKeyboardSession()).endsAt !== 0) {
        Alert.alert('Keyboard Session Is Running', 'Stop the keyboard session before starting Dictation from Control Center.');
        return;
      }
      if (!isParakeetLanguage(state.settings.language)) {
        Alert.alert(`Parakeet Doesn’t Support ${languageLabel(state.settings.language)}`, 'Choose a supported language in Settings › Transcription to use Control Center.');
        return;
      }
      if (await speech.getModelState(checkedLocalLanguage(state.settings.language)) !== 'ready') {
        Alert.alert('Parakeet Needed', 'Download it in Settings › Transcription › On This iPhone, then try again.');
        return;
      }
      if (mounted && AppState.currentState === 'active') await controller.startControlDictation();
    };
    const control = () => {
      void handleControl().catch((error: unknown) => {
        if (mounted) Alert.alert('Couldn’t Start Dictation', error instanceof Error ? error.message : 'Open Shuddhalekhan and try again.');
      });
    };
    const controlListener = speech?.consumeControlDictation ? speech.addListener('onControlDictation', control) : undefined;
    control();
    const recordingInterrupted = speech?.getForegroundRecordingInterrupted
      ? speech.addListener('onForegroundRecordingInterrupted', () => controller.recordingInterrupted())
      : undefined;
    const stopped = onAgentRunStopped(controller.agentRunStopped);
    const approvalAction = onAgentApprovalAction(() => { void controller.consumeApprovalAction(); });
    const open = (url: string) => {
      void Promise.all([controller.initialize(), whenActive()]).then(([, active]) => {
        if (url === 'shuddhalekhan://system-dictation') return;
        if (!keyboardSessionLink.test(url)) return controller.openActivity(url);
        if (!active) return;
        startSessionRef.current().catch((e: unknown) => Alert.alert('Keyboard Session', e instanceof Error ? e.message : 'Could not start the session.'));
      });
    };
    const links = Linking.addEventListener('url', event => open(event.url));
    void Linking.getInitialURL().then(url => { if (url) open(url); }).catch(() => {});
    const subscription = AppState.addEventListener('change', next => {
      // The permission prompt and share sheet can make iOS inactive without backgrounding the app.
      if (next === 'background') {
        void speech?.cancelForegroundRecordingCue?.().catch(() => {});
        void controller.enterBackground();
      }
      if (next === 'active') {
        void controller.enterForeground();
        control();
      }
    });
    return () => { mounted = false; controlListener?.remove(); subscription.remove(); links.remove(); recordingInterrupted?.remove(); stopped?.remove(); approvalAction?.remove(); controllerRef.current = null; controller.cancel(); };
  }, [controller]);

  useEffect(() => {
    if (state.phase !== 'recording' || state.recordingStartedAt === null) return;
    const started = state.recordingStartedAt;
    const timer = setInterval(() => {
      const currentTime = Date.now();
      const elapsed = Math.floor((currentTime - started) / 1000);
      setNow(currentTime);
      if (elapsed >= controller.recordingLimitSeconds()) void controller.stopRecording();
    }, 1000);
    return () => clearInterval(timer);
  }, [controller, state.phase, state.recordingStartedAt]);

  return {
    ...state, controlDictationOpenCount, elapsedSeconds: state.phase === 'recording' && state.recordingStartedAt !== null ? Math.max(0, Math.floor((now - state.recordingStartedAt) / 1000)) : 0,
    chatgpt, signInChatGpt: chatGptAuth.signIn, signOutChatGpt: chatGptAuth.signOut, listChatGptModels: chatGptAuth.listModels,
    localModel: localModels[localModelKey(state.settings.language)], localModels, installLocalModel, preparingModel,
    keyboardSession, stopKeyboardSession, startKeyboardSession: startSession,
    // The keyboard session holds the microphone, so recording here ends it first.
    // The controller is told directly rather than waiting for the native end event.
    startRecording: async (intent: RecordingIntent) => {
      if (keyboardSession.active) {
        await stopKeyboardSession();
        await controller.handleKeyboardSession({ endsAt: 0, phase: 'idle', agentReady: false });
      }
      await controller.startRecording(intent);
    },
    /** Microphone level 0–1 on the keyboard's dB scale, read on demand so it never re-renders the app. */
    inputLevel: () => {
      try { return Math.min(1, Math.max(0, ((recorder.getStatus().metering ?? -160) + 50) / 50)); }
      catch { return 0; }
    },
    sendDraft: controller.sendDraft, editDraft: controller.editDraft, recordingLimit: controller.recordingLimitSeconds(),
    stopRecording: controller.stopRecording, cancel: controller.cancel,
    retryAgent: controller.retryAgent, resolveApproval: controller.resolveApproval,
    saveSettings: controller.saveSettings, resetSettings: controller.resetSettings,
    clearResults: controller.clearResults, dismissError: controller.dismissError,
  };
}
