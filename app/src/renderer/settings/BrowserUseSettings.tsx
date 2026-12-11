import { useEffect, useId, useState } from 'react';
import { DEFAULT_BROWSER_USE_CONFIG, type BrowserUseStatus } from '../../shared/browser-use';
import { SectionHeader, SettingsCard } from './ui/SectionHeader';
import { ToggleRow } from './ui/rows';
import { EngineRow } from './ComputerUseSettings';
import { ipcErrorMessage } from './use-settings-persistence';
import type { SettingsSectionProps } from './settings-section-props';

const FIELD_ID_ENABLED = 'browser-use-enabled';

export function BrowserUseSettings({ config, persistence, settingsIpc }: SettingsSectionProps) {
  const [status, setStatus] = useState<BrowserUseStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enabledErrorId = useId();

  useEffect(() => {
    let active = true;
    // A pushed status is always newer than the initial read, so the read never overwrites it.
    let pushed = false;
    const off = settingsIpc.onBrowserUseStatusChanged((next) => {
      pushed = true;
      setStatus(next);
    });
    settingsIpc.getBrowserUseStatus()
      .then((next) => { if (active && !pushed) setStatus(next); })
      .catch((cause) => { if (active) setError(ipcErrorMessage(cause, 'Could not read Browser Use status.')); });
    return () => {
      active = false;
      off?.();
    };
  }, [settingsIpc]);

  const run = async (action: () => Promise<BrowserUseStatus | void>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      const next = await action();
      if (next) setStatus(next);
    } catch (cause) {
      setError(ipcErrorMessage(cause, fallback));
    } finally {
      setBusy(false);
    }
  };

  const browserUse = config.agent.browserUse ?? DEFAULT_BROWSER_USE_CONFIG;
  const ready = status?.state === 'installed' && status.chrome;
  const supported = status !== null && status.state !== 'unsupported';

  return (
    <div className="space-y-8">
      <SectionHeader
        title="Browser Use"
        description="Let Agent Mode read and use websites in its own Chrome, out of sight, while you keep working."
      />

      <SettingsCard>
        <EngineRow
          title="Browser helper"
          removeWarning="Deletes the agent browser's profile and every sign-in in it. Browser Use stops working until you install the helper again."
          description="Install once to let Agent Mode drive Chrome. The agent browser keeps its own profile, separate from yours; removing it deletes that profile and its sign-ins."
          status={status}
          busy={busy}
          onInstall={() => void run(settingsIpc.installBrowserUse, 'Could not install Browser Use.')}
          onCancel={() => void run(settingsIpc.cancelBrowserUseInstall, 'Could not cancel the download.')}
          onRemove={() => void run(settingsIpc.uninstallBrowserUse, 'Could not remove Browser Use.')}
        />
        {supported && !status.chrome ? (
          <p role="status" className="border-b border-border/50 py-3.5 text-xs leading-5 text-muted-foreground last:border-b-0">
            Browser Use drives Google Chrome, which isn&apos;t installed. Install Chrome, then reopen this page.
          </p>
        ) : null}
        {supported ? (
          <ToggleRow
            title="Let the agent use websites"
            description={config.agent.enabled
              ? 'The first time the agent uses a site, it asks you to allow it for that command and its replies. What it reads from a page is sent to your selected model.'
              : 'Turn on Agent Mode first. What the agent reads from a page is sent to your selected model.'}
            checked={browserUse.enabled}
            // Turning it off never needs the helper, Chrome or Agent Mode.
            disabled={busy || (!browserUse.enabled && (!ready || !config.agent.enabled))}
            tone="agent"
            errorId={enabledErrorId}
            error={persistence.fieldErrors[FIELD_ID_ENABLED]}
            onChange={(enabled) => { void persistence.commit('agent', { ...config.agent, browserUse: { ...browserUse, enabled } }, FIELD_ID_ENABLED); }}
          />
        ) : null}
      </SettingsCard>

      {error ? (
        <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive break-words">
          {error}
        </p>
      ) : null}
    </div>
  );
}
