import { hasChosenMicrophone } from '../../shared/microphone-selection';
import { useEffect, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type {
  AudioDevice,
  RecordingIntent,
  ShortcutBinding,
  ShortcutsConfig,
} from '../../types/ipc';
import { assessBinding, formatBinding } from '../../shared/shortcut-bindings';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { SectionHeader, SettingsCard, SettingsPanel, SettingsPanelHeader } from './ui/SectionHeader';
import { Keycaps, SelectRow, ToggleRow } from './ui/rows';
import type { SettingsSectionProps } from './settings-section-props';
import {
  captureKeyDown,
  captureKeyUp,
  EMPTY_CAPTURE_STATE,
  type ShortcutCaptureResult,
  type ShortcutCaptureState,
} from './shortcut-capture';
import type { DesktopStatus } from '../../shared/desktop-status';
import { activeTrigger, useDesktopStatus } from './use-desktop-status';

/** Starting and capturing own main's shortcut suspension; confirming has already released it. */
type CaptureFlow =
  | { phase: 'idle' }
  | { phase: 'starting' }
  | { phase: 'capturing'; keys: ShortcutCaptureState }
  | { phase: 'confirming'; binding: ShortcutBinding; message: string };

const IDLE_FLOW: CaptureFlow = { phase: 'idle' };

export function ShortcutsSettings(props: SettingsSectionProps) {
  const { settingsIpc, config, persistence } = props;
  const desktopStatus = useDesktopStatus(settingsIpc);
  const [paused, setPaused] = useState(false);
  const [pauseError, setPauseError] = useState<string | undefined>();

  const [microphones, setMicrophones] = useState<AudioDevice[]>([]);
  useEffect(() => {
    settingsIpc.listMicrophones().then(setMicrophones).catch(() => setMicrophones([]));
  }, [settingsIpc]);
  const selectedMicrophone = hasChosenMicrophone(config.selectedDeviceId) ? config.selectedDeviceId : 'default';
  const microphoneOptions = [
    { value: 'default', label: 'System default' },
    ...microphones
      .filter((device) => device.deviceId !== 'default')
      .map((device, index) => ({ value: device.deviceId, label: device.label || `Microphone ${index + 1}` })),
  ];
  // A chosen microphone that is unplugged still shows, so the select never lies about the saved value.
  if (!microphoneOptions.some((option) => option.value === selectedMicrophone)) {
    microphoneOptions.push({ value: selectedMicrophone, label: 'Chosen microphone (not connected)' });
  }

  useEffect(() => {
    let mounted = true;
    settingsIpc.getShortcutsPaused()
      .then((value) => mounted && setPaused(value))
      .catch(() => mounted && setPauseError('Could not read the global shortcut state.'));
    const off = settingsIpc.onShortcutsPausedChanged(setPaused);
    return () => {
      mounted = false;
      off?.();
    };
  }, [settingsIpc]);

  const updatePaused = async (value: boolean) => {
    setPaused(value);
    setPauseError(undefined);
    try {
      setPaused(await settingsIpc.setShortcutsPaused(value));
    } catch {
      setPaused(!value);
      setPauseError('Could not update the global shortcut state.');
    }
  };

  return (
    <div className="space-y-8">
      <SectionHeader
        title="Shortcuts"
        description="A global key for each mode, and the microphone they record from."
      />

      <SettingsPanel aria-label="Shortcut bindings">
        <SettingsPanelHeader title="Recording" />
        <SettingsCard>
          {desktopStatus?.shortcuts.backend === 'unavailable' ? (
            <p className="border-b border-border/50 py-3.5 text-xs leading-5 text-destructive" role="alert">
              <strong>Global shortcuts are unavailable.</strong> {desktopStatus.shortcuts.error}
            </p>
          ) : null}
          <ShortcutRow intent="dictation" desktopStatus={desktopStatus} {...props} />
          <ShortcutRow intent="agent" desktopStatus={desktopStatus} {...props} />
        </SettingsCard>
        {desktopStatus?.shortcuts.backend === 'evdev' ? (
          <p className="mt-2 text-xs leading-5 text-muted-foreground">
            Shortcuts are read from your keyboard devices (input group access), so the keys you press still reach the app you are typing in.
          </p>
        ) : null}
      </SettingsPanel>

      <SettingsPanel aria-label="Global shortcut pause">
        <SettingsPanelHeader title="Input" />
        <SettingsCard>
          <ToggleRow
            title="Pause global shortcuts"
            description="Let the keys pass through to other apps until you turn this off or restart Shuddhalekhan."
            checked={paused}
            errorId="shortcut-pause-error"
            error={pauseError}
            onChange={(value) => void updatePaused(value)}
          />
          {paused ? (
            <p className="-mt-1 pb-3.5 text-xs leading-5 text-warning" role="status">
              <strong>Global shortcuts are paused.</strong> New Dictation and Agent Mode sessions will not start.
            </p>
          ) : null}
          <SelectRow
            label="Microphone"
            value={selectedMicrophone}
            options={microphoneOptions}
            errorId="microphone-error"
            error={persistence.fieldErrors.microphone}
            onChange={(value) => void persistence.commit('selectedDeviceId', value, 'microphone')}
          />
          <ToggleRow
            title="Keep microphone ready"
            description="Starts recording right away and keeps the half second before you press the Dictation shortcut, so your first word is not cut off (when WhisperLiveKit shows live previews, recording starts at the press). That audio stays in memory and is sent only when you dictate. The microphone stays on between recordings: your system shows it in use, and Bluetooth headsets may stay in lower-quality call audio."
            checked={config.warmMicrophone}
            errorId="warm-microphone-error"
            error={persistence.fieldErrors['warm-microphone']}
            onChange={(value) => void persistence.commit('warmMicrophone', value, 'warm-microphone')}
          />
          <ToggleRow
            title="Recording sounds"
            description="A quiet cue when recording starts, when it stops, and when something fails."
            checked={config.recordingSounds}
            errorId="recording-sounds-error"
            error={persistence.fieldErrors['recording-sounds']}
            onChange={(value) => void persistence.commit('recordingSounds', value, 'recording-sounds')}
          />
          {config.recordingSounds ? (
            <div className="-mt-1 flex items-center gap-1 pb-3">
              <span className="mr-1 text-xs text-muted-foreground">Preview</span>
              {(['start', 'stop', 'error'] as const).map((cue) => (
                <Button key={cue} type="button" variant="ghost" size="sm" onClick={() => void settingsIpc.previewCue(cue)}>
                  {cue[0].toUpperCase() + cue.slice(1)}
                </Button>
              ))}
            </div>
          ) : null}
        </SettingsCard>
      </SettingsPanel>
    </div>
  );
}

function ShortcutRow({
  intent,
  config,
  settingsIpc,
  persistence,
  desktopStatus,
}: SettingsSectionProps & { intent: RecordingIntent; desktopStatus: DesktopStatus | null }) {
  const shortcut = config.shortcuts[intent];
  const dormant = intent === 'agent' && !config.agent.enabled;
  // Dormant shortcuts are not registered, so show what is saved rather than what is live.
  const trigger = activeTrigger(dormant ? null : desktopStatus, intent, shortcut.binding);
  const triggerText = trigger.kind === 'active'
    ? trigger.text
    : trigger.kind === 'checking' ? formatBinding(shortcut.binding) : 'Not assigned';
  // The unavailable backend is explained once above both rows.
  const triggerNote = trigger.kind === 'checking'
    ? 'Checking whether the shortcut is active…'
    : trigger.kind === 'inactive' && shortcut.binding && desktopStatus?.shortcuts.backend !== 'unavailable'
      ? trigger.message
      : null;
  const otherIntent = intent === 'dictation' ? 'agent' : 'dictation';
  const label = intent === 'dictation' ? 'Dictation' : 'Agent Mode';
  const fieldId = `shortcut-${intent}`;
  const [flow, setFlowState] = useState<CaptureFlow>(IDLE_FLOW);
  // Key events and the async begin read the latest flow before React re-renders.
  const flowRef = useRef(flow);
  const [message, setMessage] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);
  const changeButtonRef = useRef<HTMLButtonElement | null>(null);
  const captureRef = useRef<HTMLDivElement | null>(null);
  const capturing = flow.phase === 'capturing';

  const setFlow = (next: CaptureFlow) => {
    flowRef.current = next;
    setFlowState(next);
  };

  const restoreFocus = () => {
    requestAnimationFrame(() => changeButtonRef.current?.focus());
  };

  // Global shortcuts are suspended while starting or capturing. Main handles begin/end
  // synchronously in IPC order, so an end sent while begin is in flight still lands after it.
  const leaveFlow = (next: CaptureFlow) => {
    const { phase } = flowRef.current;
    setFlow(next);
    if (phase === 'starting' || phase === 'capturing') void settingsIpc.endShortcutCapture();
  };

  useEffect(() => {
    return () => {
      const { phase } = flowRef.current;
      flowRef.current = IDLE_FLOW;
      if (phase === 'starting' || phase === 'capturing') void settingsIpc.endShortcutCapture();
    };
    // settingsIpc is stable for the lifetime of a rendered Settings window.
    // oxlint-disable-next-line react/exhaustive-deps
  }, []);

  useEffect(() => {
    if (capturing) captureRef.current?.focus();
  }, [capturing]);

  const commitBinding = async (binding: ShortcutBinding | null) => {
    const next: ShortcutsConfig = {
      ...config.shortcuts,
      [intent]: { ...shortcut, binding },
    };
    leaveFlow(IDLE_FLOW);
    setMessage({
      text: binding ? `${label} shortcut saved as ${formatBinding(binding)}.` : `${label} shortcut cleared.`,
      tone: 'info',
    });
    await persistence.commit('shortcuts', next, fieldId);
    restoreFocus();
  };

  const beginCapture = async () => {
    const { phase } = flowRef.current;
    if (phase === 'starting' || phase === 'capturing') return;
    const starting: CaptureFlow = { phase: 'starting' };
    // Clear or unmount may retire this start (and send its end) while begin is in flight.
    const ownsStart = () => flowRef.current === starting;
    setFlow(starting);
    setMessage(null);
    try {
      await settingsIpc.beginShortcutCapture();
      if (!ownsStart()) return;
      setFlow({ phase: 'capturing', keys: EMPTY_CAPTURE_STATE });
      setMessage({
        text: `Recording a new ${label} shortcut. Press keys, or Escape to cancel.`,
        tone: 'info',
      });
    } catch {
      if (!ownsStart()) return;
      setFlow(IDLE_FLOW);
      setMessage({ text: 'Could not start recording a new shortcut. Try again.', tone: 'error' });
    }
  };

  const cancelCapture = () => {
    leaveFlow(IDLE_FLOW);
    setMessage({ text: `${label} shortcut capture cancelled.`, tone: 'info' });
    restoreFocus();
  };

  const processResult = (result: ShortcutCaptureResult) => {
    if (flowRef.current.phase !== 'capturing') return;
    setFlow({ phase: 'capturing', keys: result.state });
    if (result.kind === 'state') return;
    if (result.kind === 'cancel') {
      cancelCapture();
      return;
    }
    if (result.kind === 'clear') {
      void commitBinding(null);
      return;
    }
    if (result.kind === 'unsupported') {
      setMessage({ text: result.message, tone: 'error' });
      setFlow({ phase: 'capturing', keys: EMPTY_CAPTURE_STATE });
      return;
    }

    const verdict = assessBinding(result.binding, config.shortcuts[otherIntent].binding);
    if (verdict.status === 'error') {
      setMessage({ text: verdict.message, tone: 'error' });
      setFlow({ phase: 'capturing', keys: EMPTY_CAPTURE_STATE });
      return;
    }
    if (verdict.status === 'warning') {
      leaveFlow({ phase: 'confirming', binding: result.binding, message: verdict.message });
      setMessage({
        text: `Confirmation required for ${formatBinding(result.binding)}.`,
        tone: 'info',
      });
      return;
    }
    void commitBinding(result.binding);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const current = flowRef.current;
    if (current.phase === 'capturing') processResult(captureKeyDown(current.keys, event.code, event.repeat));
  };

  const handleKeyUp = (event: React.KeyboardEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const current = flowRef.current;
    if (current.phase === 'capturing') processResult(captureKeyUp(current.keys, event.code));
  };

  const updateActivationMode = (activationMode: 'push-to-talk' | 'toggle') => {
    const next: ShortcutsConfig = {
      ...config.shortcuts,
      [intent]: { ...shortcut, activationMode },
    };
    setMessage(null);
    if (intent === 'dictation') void persistence.commitTranscription({ shortcuts: next }, `${fieldId}-mode`);
    else void persistence.commit('shortcuts', next, `${fieldId}-mode`);
  };
  const statusError = persistence.fieldErrors[fieldId] ?? persistence.fieldErrors[`${fieldId}-mode`];

  const previewBinding: ShortcutBinding | null = flow.phase === 'capturing' && flow.keys.started
    ? { keyCode: flow.keys.keyCode, modifiers: flow.keys.modifiers }
    : null;

  return (
    <div className="border-b border-border/50 py-3.5 last:border-b-0">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between md:gap-6">
        <div className="min-w-0 space-y-0.5">
          <h3 className="text-sm font-medium">{label}</h3>
          <p className="text-xs leading-5 text-muted-foreground">
            {dormant
              ? 'Saved. Works once Agent Mode is on.'
              : shortcut.activationMode === 'toggle'
                ? 'Press once to start and again to stop.'
                : 'Hold the shortcut to record; release it to stop.'}
          </p>
          {triggerNote ? (
            <p className={`text-xs leading-5 ${trigger.kind === 'checking' ? 'text-muted-foreground' : 'text-warning'}`}>
              {triggerNote}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Keycaps
            value={triggerText}
            label={`${label} shortcut: ${triggerText}`}
          />
          <Select
            value={shortcut.activationMode}
            onValueChange={(value) => updateActivationMode(value as 'push-to-talk' | 'toggle')}
          >
            <SelectTrigger className="h-8 w-[8.5rem]" aria-label={`${label} activation mode`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="push-to-talk">Push to Talk</SelectItem>
              <SelectItem value="toggle">Toggle</SelectItem>
            </SelectContent>
          </Select>
          <Button ref={changeButtonRef} size="sm" variant="outline" onClick={() => void beginCapture()}>
            Change
          </Button>
          <ConfirmButton
            disabled={!shortcut.binding}
            confirm={{ title: `Clear the ${label} shortcut?`, description: `${label} has no shortcut until you choose one with Change.`, confirmLabel: 'Clear' }}
            onConfirm={() => void commitBinding(null)}
          >
            Clear
          </ConfirmButton>
        </div>
      </div>

      {capturing ? (
        <div
          ref={captureRef}
          tabIndex={0}
          role="group"
          aria-label={`Capture ${label} shortcut`}
          aria-describedby={`${fieldId}-capture-help`}
          onKeyDown={handleKeyDown}
          onKeyUp={handleKeyUp}
          onBlur={cancelCapture}
          className="mt-3 rounded-lg border border-primary/50 bg-primary/5 p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <p className="text-sm font-medium">Press the new shortcut</p>
          <div className="mt-3 min-h-7">
            {previewBinding ? (
              <Keycaps value={formatBinding(previewBinding)} label={`Pressed: ${formatBinding(previewBinding)}`} />
            ) : (
              <span className="text-sm text-muted-foreground">Waiting for keys…</span>
            )}
          </div>
          <p id={`${fieldId}-capture-help`} className="mt-3 text-xs text-muted-foreground">
            Release all keys to save. Escape cancels. Backspace or Delete clears while waiting; hold a modifier first to assign either key.
          </p>
        </div>
      ) : null}

      {flow.phase === 'confirming' ? (
        <div className="mt-3 rounded-lg border border-warning/50 bg-warning/10 p-4" role="alert">
          <div className="flex gap-3">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
            <div className="space-y-3">
              <div>
                <p className="text-sm font-medium">This shortcut can disrupt normal typing</p>
                <p className="mt-1 text-xs text-muted-foreground">{flow.message}</p>
              </div>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => void commitBinding(flow.binding)}>Use anyway</Button>
                <Button size="sm" variant="outline" onClick={cancelCapture}>Cancel</Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <p
        id={`${fieldId}-status`}
        role="status"
        aria-live="polite"
        className={`text-xs empty:hidden [&:not(:empty)]:mt-3 ${message?.tone === 'error' || (!message && statusError) ? 'text-destructive' : 'text-muted-foreground'}`}
      >
        {message?.text ?? statusError ?? ''}
      </p>
    </div>
  );
}
