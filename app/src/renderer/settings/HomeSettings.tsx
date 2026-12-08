import { hasChosenMicrophone } from '../../shared/microphone-selection';
import { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { AuditRunSummary, TranscriptionReadiness } from '../../types/ipc';
import { activeTrigger, useDesktopStatus } from './use-desktop-status';
import type { SettingsSectionProps } from './settings-section-props';
import type { SettingsSectionId } from './settings-nav';
import { Keycaps, Tag, type TagTone } from './ui/rows';
import { transcriptionProviderLabel } from './settings-model';
import { SectionHeader, SettingsCard, SettingsPanel, SettingsPanelHeader } from './ui/SectionHeader';

interface HomeSettingsProps extends SettingsSectionProps {
  onOpenRun: (agentRunId: string) => void;
}

const READINESS_TONE: Record<TranscriptionReadiness['state'], TagTone> = {
  ready: 'success',
  checking: 'neutral',
  degraded: 'warning',
  unavailable: 'error',
};

// Only these engines are actually reached by the readiness check; the rest only validate settings.
const LIVE_CHECKED = new Set<string>(['managed-local', 'whisper-live-kit']);

const READINESS_LABEL: Record<TranscriptionReadiness['state'], string> = {
  ready: 'Ready',
  checking: 'Checking',
  degraded: 'Limited',
  unavailable: 'Not ready',
};

/** Landing section: is everything ready, how do I start, what happened lately. */
export function HomeSettings({ config, mcpStatuses, settingsIpc, onNavigate, onOpenRun }: HomeSettingsProps) {
  // Kept per engine, so a late result for an engine the user switched away from cannot replace the current one's.
  const [readinessByEngine, setReadinessByEngine] = useState<Partial<Record<string, TranscriptionReadiness>>>({});
  const [runs, setRuns] = useState<AuditRunSummary[] | null>(null);
  const desktopStatus = useDesktopStatus(settingsIpc);

  useEffect(() => {
    const store = (next: TranscriptionReadiness) => setReadinessByEngine((all) => ({ ...all, [next.providerId]: next }));
    const off = settingsIpc.onTranscriptionReadinessChanged(store);
    settingsIpc.checkTranscriptionReadiness().then(store).catch(() => undefined);
    settingsIpc.getAuditRuns().then((all) => setRuns(all.slice(0, 5))).catch(() => setRuns([]));
    return () => off?.();
  }, [settingsIpc]);

  const readiness = readinessByEngine[config.transcription.activeProvider] ?? null;
  const servers = config.agent.mcpServers;
  const enabledServers = servers.filter((server) => server.enabled);
  const connected = enabledServers.filter((server) => mcpStatuses[server.id]?.status === 'connected').length;
  const hasChosenMic = hasChosenMicrophone(config.selectedDeviceId);
  const dictation = activeTrigger(desktopStatus, 'dictation', config.shortcuts.dictation.binding);
  const agent = activeTrigger(desktopStatus, 'agent', config.shortcuts.agent.binding);
  const delivery = desktopStatus?.delivery;

  return (
    <div className="space-y-8">
      <SectionHeader
        title="Home"
        description={(
          <>
            {dictation.kind === 'active' ? (
              <>Press <InlineKeys binding={dictation.text} /> to dictate</>
            ) : dictation.kind === 'checking' ? (
              <>Checking your shortcuts</>
            ) : (
              <LinkButton onClick={() => onNavigate('shortcuts')}>
                {config.shortcuts.dictation.binding ? 'Your Dictation shortcut is not active' : 'Assign a Dictation shortcut'}
              </LinkButton>
            )}
            {config.agent.enabled && agent.kind === 'active' ? (
              <> or <InlineKeys binding={agent.text} /> to ask the agent</>
            ) : null}
            .
          </>
        )}
      />

      <SettingsPanel>
        <SettingsPanelHeader title="Readiness" />
        <SettingsCard>
          <StatusRow
            label="Speech engine"
            detail={readiness?.state !== 'ready' ? readiness?.message ?? ''
              // Managed Local's message names the processor and any GPU fallback.
              : config.transcription.activeProvider === 'managed-local' ? `${transcriptionProviderLabel('managed-local')} · ${readiness.message}`
              : transcriptionProviderLabel(config.transcription.activeProvider)}
            tone={readiness ? READINESS_TONE[readiness.state] : 'neutral'}
            status={!readiness ? 'Checking'
              : readiness.state === 'ready' && !LIVE_CHECKED.has(config.transcription.activeProvider) ? 'Configured'
              : READINESS_LABEL[readiness.state]}
            section="transcription"
            onNavigate={onNavigate}
          />
          {/* Separate from the speech engine: a ready transcriber can still be unable to type into apps. */}
          <StatusRow
            label="Text insertion"
            detail={delivery?.message ?? 'Checking…'}
            tone={delivery ? (delivery.available ? 'success' : 'warning') : 'neutral'}
            status={delivery ? (!delivery.available ? 'Unavailable'
              : desktopStatus?.waylandInsertion?.state === 'ready' ? 'Best effort' : 'Automatic') : 'Checking'}
            section="transcription"
            onNavigate={onNavigate}
          />
          <StatusRow
            label="Microphone"
            detail=""
            tone="success"
            status={hasChosenMic ? 'Chosen device' : 'System default'}
            section="shortcuts"
            onNavigate={onNavigate}
          />
          <StatusRow
            label="Agent Mode"
            detail={config.agent.enabled ? config.agent.provider.model || 'No model set' : 'Voice commands to an agent with your tools'}
            tone={config.agent.enabled ? 'success' : 'neutral'}
            status={config.agent.enabled ? 'On' : 'Off'}
            section="agent"
            onNavigate={onNavigate}
          />
          {config.agent.enabled ? (
            <StatusRow
              label="MCP servers"
              detail={!servers.length ? 'Add one in MCP Servers' : enabledServers.map((server) => server.displayName).join(', ')}
              tone={enabledServers.length === 0 ? 'neutral' : connected === enabledServers.length ? 'success' : 'warning'}
              status={!servers.length ? 'None' : enabledServers.length ? `${connected} of ${enabledServers.length} connected` : 'All off'}
              section="mcp"
              onNavigate={onNavigate}
            />
          ) : null}
        </SettingsCard>
      </SettingsPanel>

      {config.agent.enabled && runs && runs.length > 0 ? (
        <SettingsPanel>
          <SettingsPanelHeader
            title="Recent agent runs"
            actions={(
              <button type="button" className="text-xs text-muted-foreground hover:text-foreground" onClick={() => onNavigate('history')}>
                View all
              </button>
            )}
          />
          <SettingsCard className="px-1.5 py-1.5">
            {runs.map((run) => (
              <button
                key={run.agentRunId}
                type="button"
                onClick={() => onOpenRun(run.agentRunId)}
                className="group flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="w-16 shrink-0 text-[11px] tabular-nums text-muted-foreground">
                  {new Date(run.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
                <span className="min-w-0 flex-1 truncate text-[13px]">{run.transcript || 'Empty prompt'}</span>
                {run.status === 'completed' ? null : <Tag tone={run.status === 'failed' ? 'error' : 'neutral'}>{run.status.charAt(0).toUpperCase() + run.status.slice(1)}</Tag>}
                <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100" />
              </button>
            ))}
          </SettingsCard>
        </SettingsPanel>
      ) : null}
    </div>
  );
}

/** Small inline keycaps that sit in a sentence instead of headlining the page. */
function InlineKeys({ binding }: { binding: string }) {
  return (
    <span className="inline-flex align-middle [&_kbd]:min-h-5 [&_kbd]:px-1.5 [&_kbd]:py-0 [&_kbd]:shadow-none">
      <Keycaps value={binding} />
    </span>
  );
}

function LinkButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="text-foreground underline underline-offset-4">
      {children}
    </button>
  );
}

function StatusRow({ label, detail, tone, status, section, onNavigate }: {
  label: string;
  detail: string;
  tone: TagTone;
  status: string;
  section: SettingsSectionId;
  onNavigate: (section: SettingsSectionId) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onNavigate(section)}
      className="group flex w-full items-center gap-4 border-b border-border/50 py-3 text-left last:border-b-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{label}</p>
        {detail ? <p className="truncate text-xs text-muted-foreground">{detail}</p> : null}
      </div>
      <Tag tone={tone}>{status}</Tag>
      <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground transition-opacity group-hover:text-foreground" />
    </button>
  );
}
