import { useEffect, useState, useTransition, useCallback, useRef } from 'react';
import type { SettingsIpc } from './settings-ipc';
import type { AuditRunDetail, AuditRunSummary, AuditEventDetail, AuditStep, AuditToolCall, AuditTurn, AuditTurnTrace } from '../../types/ipc';
import { renderMarkdown } from '../markdown';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tag } from './ui/rows';
import {
  XCircle,
  ChevronRight,
  Copy,
  Check,
  RotateCw,
  Search,
  X,
  Ban,
  Circle,
} from 'lucide-react';
import {
  getNextListboxIndex,
  isListboxActivateKey,
  isListboxNavKey,
} from './audit-history-nav';
import {
  filterAuditRuns,
  STATUS_FILTERS,
  describeTrace,
  formatDuration,
  summarizeRunError,
  toolLabel,
  type StatusFilter,
} from './audit-history-model';

interface AuditHistorySettingsProps {
  settingsIpc: SettingsIpc;
  /** Run to open first, e.g. when arriving from Home or the command palette. */
  initialRunId?: string | null;
}

const LIVE_REFRESH_DEBOUNCE_MS = 500;

/** The selected run's timeline. A failed live refresh keeps the events it already showed. */
type RunDetail =
  | { runId: string; status: 'loading' }
  | { runId: string; status: 'loaded'; run: AuditRunDetail }
  | { runId: string; status: 'failed'; run: AuditRunDetail | null };

export function AuditHistorySettings({ settingsIpc, initialRunId = null }: AuditHistorySettingsProps) {
  const [runs, setRuns] = useState<AuditRunSummary[]>([]);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [detail, setDetail] = useState<RunDetail | null>(
    initialRunId ? { runId: initialRunId, status: 'loading' } : null,
  );
  const [isPending, startTransition] = useTransition();
  const [runsLoadFailed, setRunsLoadFailed] = useState(false);
  // Read by async callbacks; written in the same tick as `detail`.
  const selectedRunIdRef = useRef<string | null>(initialRunId);
  const runsQueryInFlightRef = useRef<Promise<void> | null>(null);
  const detailQueryInFlightRef = useRef<string | null>(null);
  // The run changed while its detail was loading: fetch it again once that load ends.
  const detailRefetchRef = useRef(false);
  const liveRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingUpdatedRunIdsRef = useRef(new Set<string>());
  // A running turn can be ended by another command's update (a new command replaces it), so any update refreshes it.
  const selectedRunningRef = useRef(false);
  const selectedRunId = detail?.runId ?? null;
  const selectedRun = detail && detail.status !== 'loading' ? detail.run : null;
  const selectedRunEvents = selectedRun?.events ?? null;

  const fetchRunDetail = useCallback((runId: string) => {
    if (detailQueryInFlightRef.current === runId) {
      detailRefetchRef.current = true;
      return;
    }
    const load = () => {
      detailQueryInFlightRef.current = runId;
      detailRefetchRef.current = false;
      // Responses for a run the user has left are dropped by the runId match.
      settingsIpc
        .getAuditRunDetail(runId)
        .then((run) => {
          setDetail((current) => current?.runId === runId ? { runId, status: 'loaded', run } : current);
        })
        .catch((err) => {
          console.error(`Failed to fetch events for run ${runId}:`, err);
          setDetail((current) => current?.runId === runId
            ? { runId, status: 'failed', run: current.status === 'loading' ? null : current.run }
            : current);
        })
        .finally(() => {
          if (detailQueryInFlightRef.current !== runId) return;
          detailQueryInFlightRef.current = null;
          if (detailRefetchRef.current && selectedRunIdRef.current === runId) load();
        });
    };
    load();
  }, [settingsIpc]);

  // Reselecting the shown run keeps its timeline; reselecting a failed one retries.
  const selectRun = useCallback((runId: string) => {
    if (selectedRunIdRef.current === runId && detail?.status !== 'failed') return;
    selectedRunIdRef.current = runId;
    setDetail({ runId, status: 'loading' });
    fetchRunDetail(runId);
  }, [detail, fetchRunDetail]);

  const fetchRuns = useCallback(() => {
    if (runsQueryInFlightRef.current) return runsQueryInFlightRef.current;

    const query = settingsIpc.getAuditRuns()
      .then((data) => {
        startTransition(() => {
          setRuns(data);
        });
        setRunsLoadFailed(false);
        if (data.length > 0 && !selectedRunIdRef.current) {
          const runId = data[0].agentRunId;
          selectedRunIdRef.current = runId;
          setDetail({ runId, status: 'loading' });
          fetchRunDetail(runId);
        }
      })
      .catch((err) => {
        console.error('Failed to fetch audit runs:', err);
        setRunsLoadFailed(true);
      })
      .finally(() => {
        runsQueryInFlightRef.current = null;
      });

    runsQueryInFlightRef.current = query;
    return query;
  }, [settingsIpc, fetchRunDetail]);

  const visibleRuns = filterAuditRuns(runs, query, statusFilter);
  const selectedVisible = visibleRuns.some((run) => run.agentRunId === selectedRunId);

  const handleRunListKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isListboxActivateKey(e.key)) {
      e.preventDefault();
      const active = visibleRuns.find((r) => r.agentRunId === selectedRunId);
      if (active) selectRun(active.agentRunId);
      return;
    }
    if (!isListboxNavKey(e.key)) return;
    e.preventDefault();
    const currentIndex = visibleRuns.findIndex((r) => r.agentRunId === selectedRunId);
    const nextIndex = getNextListboxIndex(currentIndex, e.key, visibleRuns.length);
    if (nextIndex === currentIndex || nextIndex < 0 || nextIndex >= visibleRuns.length) return;
    const nextRun = visibleRuns[nextIndex];
    if (!nextRun) return;
    selectRun(nextRun.agentRunId);
    const container = e.currentTarget;
    requestAnimationFrame(() => {
      const items = container.querySelectorAll<HTMLElement>('[role="option"]');
      items[nextIndex]?.focus();
    });
  }, [visibleRuns, selectedRunId, selectRun]);

  useEffect(() => {
    fetchRuns();
    if (selectedRunIdRef.current) fetchRunDetail(selectedRunIdRef.current);

    const unsubscribe = settingsIpc.onAuditRunUpdated((updatedRunId) => {
      pendingUpdatedRunIdsRef.current.add(updatedRunId);
      if (liveRefreshTimerRef.current) {
        clearTimeout(liveRefreshTimerRef.current);
      }

      liveRefreshTimerRef.current = setTimeout(() => {
        liveRefreshTimerRef.current = null;
        const updatedRunIds = pendingUpdatedRunIdsRef.current;
        pendingUpdatedRunIdsRef.current = new Set<string>();
        void fetchRuns();

        const selected = selectedRunIdRef.current;
        if (selected && (updatedRunIds.has(selected) || selectedRunningRef.current)) {
          fetchRunDetail(selected);
        }
      }, LIVE_REFRESH_DEBOUNCE_MS);
    });

    return () => {
      unsubscribe?.();
      if (liveRefreshTimerRef.current) {
        clearTimeout(liveRefreshTimerRef.current);
      }
    };
  }, [settingsIpc, fetchRuns, fetchRunDetail]);

  useEffect(() => {
    selectedRunningRef.current = selectedRun?.turns.at(-1)?.status === 'running';
  }, [selectedRun]);

  const selectedRunSummary = runs.find((r) => r.agentRunId === selectedRunId);
  const headerStartedAt = selectedRunSummary?.startedAt ?? selectedRun?.turns[0]?.startedAt;
  const firstStatus = selectedRun?.turns[0]?.status ?? (selectedRunSummary?.replies === 0 ? selectedRunSummary.status : undefined);

  return (
    <div className="flex h-full flex-1 overflow-hidden rounded-xl border border-border/60 bg-card">
      <div className="flex h-full w-72 flex-col border-r border-border/60">
        <div className="flex shrink-0 items-center gap-1 border-b border-border/60 p-2">
          <div className="relative min-w-0 flex-1">
            <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search runs"
              aria-label="Search runs"
              className="h-8 border-transparent bg-transparent pl-8 text-[13px] shadow-none focus-visible:border-border"
            />
          </div>
          <Select value={statusFilter} onValueChange={(value) => setStatusFilter(value as StatusFilter)}>
            <SelectTrigger aria-label="Filter runs by status" className="h-8 w-auto gap-1 border-transparent bg-transparent px-2 text-xs text-muted-foreground shadow-none">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              {STATUS_FILTERS.map((filter) => (
                <SelectItem key={filter.value} value={filter.value}>{filter.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Refresh agent history"
            onClick={() => {
              void fetchRuns();
              // The selected run's turns come from its detail, so it reloads too.
              if (selectedRunIdRef.current) fetchRunDetail(selectedRunIdRef.current);
            }}
            disabled={isPending}
            className="h-8 w-8 text-muted-foreground hover:text-foreground"
          >
            <RotateCw className={`h-4 w-4 ${isPending ? 'motion-safe:animate-spin' : ''}`} />
          </Button>
        </div>
        <ScrollArea className="flex-1 min-h-0">
          <div className="space-y-0.5 p-1.5" role="listbox" aria-label="Agent run history" onKeyDown={handleRunListKeyDown}>
            {runsLoadFailed ? (
              <div role="alert" className="py-2 text-center text-xs text-destructive">
                Couldn&apos;t load run history.
              </div>
            ) : null}
            {runs.length === 0 && !runsLoadFailed ? (
              <div className="py-8 text-center text-xs text-muted-foreground">
                No agent runs recorded yet.
              </div>
            ) : null}
            {runs.length > 0 && visibleRuns.length === 0 ? (
              <div className="py-8 text-center text-xs text-muted-foreground">
                No runs match.
              </div>
            ) : null}
            {visibleRuns.map((run, index) => {
              const isActive = selectedRunId === run.agentRunId;
              // When filters hide the selected run, the first match keeps the list reachable by Tab.
              const isTabStop = isActive || (index === 0 && !selectedVisible);
              return (
                  <div
                    key={run.agentRunId}
                    role="option"
                    aria-selected={isActive}
                    tabIndex={isTabStop ? 0 : -1}
                    onClick={() => selectRun(run.agentRunId)}
                    className={`cursor-pointer rounded-lg px-3 py-2.5 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      isActive ? 'bg-secondary' : 'hover:bg-muted/30'
                    }`}
                  >
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <span className="text-[11px] tabular-nums text-muted-foreground">
                        {formatDate(run.startedAt)}, {formatTime(run.startedAt)}
                      </span>
                      {run.status === 'completed' ? null : <StatusBadge status={run.status} />}
                    </div>
                    <p className="mb-1.5 line-clamp-2 select-none text-[13px] leading-5 text-foreground">
                      {run.transcript || <span className="italic text-muted-foreground/80">(Empty prompt)</span>}
                    </p>
                    {run.replies > 0 || run.tools.length > 0 ? (
                      <p className="truncate text-[11px] text-muted-foreground">
                        {run.replies > 0 ? `${run.replies} ${run.replies === 1 ? 'reply' : 'replies'}` : null}
                        {run.replies > 0 && run.tools.length > 0 ? ' · ' : null}
                        {run.tools.slice(0, 3).map(toolLabel).join(' · ')}
                        {run.tools.length > 3 ? ` +${run.tools.length - 3}` : ''}
                      </p>
                    ) : null}
                  </div>
              );
            })}
          </div>
        </ScrollArea>
      </div>
      <div className="flex h-full min-w-0 flex-1 flex-col">
        {selectedRunId ? (
          <ScrollArea className="h-full min-h-0 flex-1">
            <div className="max-w-3xl space-y-6 px-6 py-5">
              <header className="space-y-1.5">
                <p className="flex items-center gap-2 text-xs text-muted-foreground">
                  {headerStartedAt ? (
                    <>
                      <span className="tabular-nums">{formatDate(headerStartedAt)}, {formatTime(headerStartedAt)}</span>
                      {/* Beside the first command, so its own status; each reply shows its own. The list's status is the latest turn's. */}
                      {firstStatus && firstStatus !== 'completed' ? <StatusBadge status={firstStatus} size="lg" /> : null}
                    </>
                  ) : null}
                </p>
                <h3 className="select-text text-base font-medium leading-snug">
                  {selectedRunSummary?.transcript || selectedRun?.turns[0]?.transcript || <span className="italic text-muted-foreground">(No prompt recorded)</span>}
                </h3>
              </header>

              {selectedRun?.turns.map((turn, index) => (
                <TurnView key={`${index}-${turn.startedAt}`} turn={turn} isReply={index > 0} />
              ))}

              <details className="group">
                <summary className="flex cursor-pointer select-none items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground">
                  <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" aria-hidden="true" />
                  Raw events
                </summary>
                <div className="mt-2">
                  {detail?.status === 'failed' ? (
                    <p role="alert" className="text-xs text-destructive">Couldn&apos;t load events for this run.</p>
                  ) : null}
                  {detail?.status === 'loading' ? (
                    <p className="text-xs text-muted-foreground">Loading events…</p>
                  ) : selectedRunEvents && selectedRunEvents.length > 0 ? (
                    <ol className="divide-y divide-border/40">
                      {selectedRunEvents.map((event) => (
                        <TimelineNode key={event.id} event={event} />
                      ))}
                    </ol>
                  ) : detail?.status === 'loaded' ? (
                    <p className="text-xs text-muted-foreground">No activity recorded for this run.</p>
                  ) : null}
                  <p className="pt-3 font-mono text-[10px] text-muted-foreground/70">
                    Run ID <span className="select-all">{selectedRunId}</span>
                  </p>
                </div>
              </details>
            </div>
          </ScrollArea>
        ) : (
          <div className="flex flex-1 items-center justify-center p-8">
            <p className="max-w-xs text-center text-xs text-muted-foreground">
              Select a run to see its prompt, response and activity.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}


function formatTime(isoString: string) {
  try {
    const d = new Date(isoString);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  } catch {
    return '00:00:00';
  }
}

function formatDate(isoString: string) {
  try {
    const d = new Date(isoString);
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

function StatusBadge({
  status,
  size = 'sm',
}: {
  status: AuditTurn['status'];
  size?: 'sm' | 'lg';
}) {
  const className = size === 'lg' ? 'text-xs' : 'text-[10px]';

  switch (status) {
    case 'completed':
      return (
        <Tag tone="success" className={className}>
          Completed
        </Tag>
      );
    case 'failed':
      return (
        <Tag tone="error" className={className}>
          Failed
        </Tag>
      );
    case 'cancelled':
      return (
        <Tag tone="neutral" className={className}>
          Cancelled
        </Tag>
      );
    case 'interrupted':
      return (
        <Tag tone="warning" className={className}>
          Interrupted
        </Tag>
      );
    case 'running':
      return (
        <Tag tone="info" className={className}>
          Running
        </Tag>
      );
    default:
      return null;
  }
}

interface TimelineNodeProps {
  event: AuditEventDetail;
}

function TimelineNode({ event }: TimelineNodeProps) {
  const [open, setOpen] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(event.payload, null, 2));
      setCopyState('copied');
    } catch (err) {
      console.error('Failed to copy payload:', err);
      setCopyState('failed');
    } finally {
      setTimeout(() => setCopyState('idle'), 2000);
    }
  };

  const info = getEventDisplayInfo(event);
  const row = (
    <span className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-baseline gap-3 py-2 text-xs">
      <span className="text-[11px] tabular-nums text-muted-foreground">{formatTime(event.createdAt)}</span>
      <span className="min-w-0">
        <span className={`font-medium ${info.tone ?? 'text-foreground'}`}>{info.title}</span>
        {info.description ? <span className="text-muted-foreground"> · {info.description}</span> : null}
      </span>
    </span>
  );

  if (!hasPayload(event)) return <li>{row}</li>;

  return (
    <li>
      <details onToggle={(toggleEvent) => setOpen(toggleEvent.currentTarget.open)}>
        <summary className="cursor-pointer list-none rounded-md hover:bg-muted/20">{row}</summary>
        {open ? (
        <div className="relative mb-2 ml-[5.25rem] rounded-md bg-muted/40">
          <Button
            variant="ghost"
            size="icon"
            onClick={handleCopy}
            className="absolute right-1.5 top-1.5 h-6 w-6 text-muted-foreground hover:text-foreground"
            title="Copy JSON"
            aria-label="Copy JSON"
          >
            {copyState === 'copied' ? (
              <Check className="h-3.5 w-3.5 text-success" />
            ) : copyState === 'failed' ? (
              <XCircle className="h-3.5 w-3.5 text-destructive" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </Button>
          <pre className="max-h-64 max-w-full select-text overflow-auto whitespace-pre-wrap p-3 pr-9 font-mono text-[11px] leading-normal text-foreground/90">
            {JSON.stringify(event.payload, null, 2)}
          </pre>
        </div>
        ) : null}
      </details>
    </li>
  );
}

/** One command or reply and how it ended. The run's first command is the page heading, so only replies repeat theirs. */
function TurnView({ turn, isReply }: { turn: AuditTurnTrace; isReply: boolean }) {
  return (
    <section className="space-y-2">
      {isReply ? (
        <div className="space-y-1 border-t border-border/40 pt-5">
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>You replied · <span className="tabular-nums">{formatTime(turn.startedAt)}</span></span>
            {turn.status === 'completed' ? null : <StatusBadge status={turn.status} />}
          </p>
          <p className="select-text text-sm font-medium leading-snug">
            {turn.transcript || <span className="italic text-muted-foreground">(No reply recorded)</span>}
          </p>
        </div>
      ) : null}
      {turn.steps.length === 0 ? (
        describeTrace(turn) ? <p className="px-0.5 text-xs text-muted-foreground">{describeTrace(turn)}</p> : null
      ) : (
        <details className="group/trace rounded-lg border border-border/50">
          <summary className="flex cursor-pointer select-none items-center gap-1.5 px-3 py-2 text-xs text-muted-foreground hover:text-foreground">
            <ChevronRight className="size-3.5 shrink-0 transition-transform group-open/trace:rotate-90" aria-hidden="true" />
            {describeTrace(turn)}
          </summary>
          <ol className="space-y-3 border-t border-border/50 px-3 py-3">
            {turn.steps.map((step, index) => <StepView key={index} step={step} />)}
          </ol>
        </details>
      )}
      {turn.response ? (
        <div className="select-text text-sm leading-relaxed">{renderMarkdown(turn.response)}</div>
      ) : turn.status === 'completed' ? (
        <p className="text-xs italic text-muted-foreground">
          Answer not saved. Earlier versions left it out after Browser Use or Computer Use.
        </p>
      ) : null}
      {turn.error ? <RunError error={turn.error} /> : null}
    </section>
  );
}

/** What the model said, then each tool it called and how that ended. */
function StepView({ step }: { step: AuditStep }) {
  return (
    <li className="space-y-1">
      {step.text ? <p className="select-text whitespace-pre-wrap text-xs leading-5 text-foreground/80">{step.text}</p> : null}
      {step.calls.length > 0 ? (
        <ul className="space-y-0.5">
          {step.calls.map((call, index) => <ToolCallRow key={index} call={call} />)}
        </ul>
      ) : null}
    </li>
  );
}

const CALL_STATES = {
  done: { Icon: Check, label: 'Done', className: 'text-success' },
  failed: { Icon: X, label: 'Failed', className: 'text-destructive' },
  denied: { Icon: Ban, label: 'Denied', className: 'text-warning' },
} as const;

function ToolCallRow({ call }: { call: AuditToolCall }) {
  const state = call.state ? CALL_STATES[call.state] : null;
  const Icon = state?.Icon ?? Circle;
  const outcome = [call.approved ? 'Approved' : '', call.state === 'denied' ? 'Denied' : '', formatDuration(call.durationMs)].filter(Boolean).join(' · ');
  return (
    <li className="flex items-start gap-2 text-xs leading-5">
      <Icon className={`mt-1 size-3 shrink-0 ${state?.className ?? 'text-muted-foreground/60'}`} aria-hidden="true" />
      {/* A denial is already in the visible outcome. */}
      {state && call.state !== 'denied' ? <span className="sr-only">{state.label}:</span> : null}
      <span className="min-w-0 flex-1">
        <span className="text-foreground">{call.label}</span>
        {call.detail ? <span className="select-text break-words text-muted-foreground"> · {call.detail}</span> : null}
        {call.error ? <span className="block select-text text-destructive">{call.error}</span> : null}
      </span>
      {outcome ? <span className="shrink-0 tabular-nums text-muted-foreground">{outcome}</span> : null}
    </li>
  );
}

function RunError({ error }: { error: string }) {
  const summary = summarizeRunError(error);
  return (
    <div className="space-y-1.5 border-l-2 border-destructive/60 pl-3">
      <p className="select-text text-sm leading-relaxed text-foreground">{summary}</p>
      {summary !== error.trim() ? (
        <details className="text-xs">
          <summary className="cursor-pointer select-none text-muted-foreground hover:text-foreground">Technical details</summary>
          <pre className="mt-1.5 max-h-48 select-text overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-3 font-mono text-[11px] leading-5 text-foreground/80">
            {error}
          </pre>
        </details>
      ) : null}
    </div>
  );
}

function hasPayload(event: AuditEventDetail): boolean {
  if (!event.payload) return false;
  return Object.keys(event.payload).length > 0;
}

interface EventDisplay {
  title: string;
  description: string;
  /** Text class for the title when the step went wrong or needed the user. */
  tone?: string;
}

function getEventDisplayInfo(event: AuditEventDetail): EventDisplay {
  const p = event.payload;

  switch (event.eventType) {
    case 'run_started':
      return {
        // A reply continues the run, so its command appears as a later start in the same timeline.
        title: typeof p.continuedMessageCount === 'number' && p.continuedMessageCount > 0 ? 'You replied' : 'Started',
        description: `"${formatPromptPreview(p.transcript)}"`,
      };
    case 'status':
      return {
        title: 'Status',
        description: unknownAsString(p.status, 'Agent status update'),
      };
    case 'tool_requests':
      return {
        title: 'Tool requested',
        description: toolCallNames(p.toolCalls),
      };
    case 'tool_results': {
      const count = Array.isArray(p.toolResults) ? p.toolResults.length : 0;
      return {
        title: 'Tool results',
        description: `${count} result${count === 1 ? '' : 's'}`,
      };
    }
    case 'approval_requested':
      return {
        title: 'Approval requested',
        tone: 'text-warning',
        description: formatServerTool(p.serverId, p.toolName),
      };
    case 'approval_decision':
      return {
        // Rows with a call id say whether the user answered; older rows did not.
        title: p.approved ? 'Approved' : p.toolCallId && !p.answered ? 'Not answered' : 'Denied',
        description: p.approved
          ? formatServerTool(p.serverId, p.toolName)
          : unknownAsString(p.message, 'No reason given'),
      };
    case 'mcp_tool_execute_started':
      return {
        title: 'Calling tool',
        description: formatServerTool(p.serverId, p.toolName),
      };
    case 'mcp_tool_execute_result':
      return {
        title: 'Tool finished',
        description: formatServerTool(p.serverId, p.toolName),
      };
    case 'mcp_tool_execute_error':
      return {
        title: 'Tool failed',
        tone: 'text-destructive',
        description: `${formatServerTool(p.serverId, p.toolName)}: ${summarizeRunError(unknownAsString(typeof p.error === 'object' && p.error !== null && 'message' in p.error ? p.error.message : p.error, 'Unknown error'))}`,
      };
    case 'empty_response_degraded':
      return {
        title: 'Empty response',
        description: unknownAsString(p.reason, "The agent didn't provide an answer."),
      };
    case 'max_step_guardrail':
      return {
        title: 'Step limit reached',
        tone: 'text-warning',
        description: `${typeof p.stepCount === 'number' ? p.stepCount : '?'} steps`,
      };
    case 'run_completed':
      return {
        title: 'Completed',
        description: '',
      };
    case 'run_interrupted':
      return {
        title: 'Interrupted',
        // Older runs stored an internal token here.
        description: p.reason === 'sidecar_shutdown' ? 'Agent Mode stopped before the run finished.' : unknownAsString(p.reason, 'Ended early'),
      };
    case 'run_cancelled':
    case 'cancelled':
      return {
        title: 'Cancelled',
        description: unknownAsString(p.reason, 'Cancelled by you'),
      };
    case 'run_failed':
      return {
        title: 'Failed',
        tone: 'text-destructive',
        description: summarizeRunError(unknownAsString(p.error, 'Unknown error')),
      };
    case 'provider_usage':
    case 'memory_usage':
      return {
        title: event.eventType === 'memory_usage' ? 'Memory model usage' : 'Model usage',
        description: typeof p.inputTokens === 'number' ? `${p.inputTokens} tokens in, ${unknownAsNumber(p.outputTokens)} out` : '',
      };
    case 'provider_warnings':
      return { title: 'Model warnings', tone: 'text-warning', description: '' };
    case 'memory_commit':
      return { title: 'Memory updated', description: '' };
    case 'skills_unavailable':
      return { title: 'Skills unavailable', tone: 'text-warning', description: unknownAsString(p.error, 'Skills could not be loaded.') };
    case 'skill_loaded':
      return p.isError ? { title: 'Could not load skill', tone: 'text-destructive', description: unknownAsString(p.name, '') }
        : { title: 'Loaded skill', description: unknownAsString(p.name, '') };
    case 'skill_resource_read':
      return p.isError ? { title: 'Could not read skill file', tone: 'text-destructive', description: unknownAsString(p.name, '') }
        : { title: 'Read skill file', description: unknownAsString(p.name, '') };
    case 'computer_use_tool_execute':
      return {
        title: p.ok === false ? 'Computer Use failed' : 'Computer Use',
        tone: p.ok === false ? 'text-destructive' : undefined,
        description: toolLabel(unknownAsString(p.toolName, '')),
      };
    case 'browser_use_tool_execute':
      return {
        title: p.ok === false ? 'Browser Use failed' : 'Browser Use',
        tone: p.ok === false ? 'text-destructive' : undefined,
        description: [toolLabel(unknownAsString(p.toolName, '')), unknownAsString(p.site, '')].filter(Boolean).join(' · '),
      };
    default:
      return {
        title: event.eventType.split('_').join(' ').replace(/^./, (c: string) => c.toUpperCase()),
        description: '',
      };
  }
}

function unknownAsNumber(value: unknown): number | string {
  return typeof value === 'number' ? value : '?';
}

function unknownAsString(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.length > 0 ? value : fallback;
}

function toolCallNames(calls: unknown): string {
  if (!Array.isArray(calls)) return 'unknown tools';
  const names = calls
    .filter((tc): tc is { toolName: string } =>
      typeof tc === 'object' && tc !== null && 'toolName' in tc && typeof tc.toolName === 'string')
    .map((tc) => tc.toolName.split('__').join('.'));
  return names.length > 0 ? names.join(', ') : 'unknown tools';
}

function formatServerTool(serverId: unknown, toolName: unknown): string {
  return `${unknownAsString(serverId, 'unknown-server')}.${unknownAsString(toolName, 'unknown-tool')}`;
}

function formatPromptPreview(transcript: unknown): string {
  if (typeof transcript !== 'string' || transcript.length === 0) {
    return '';
  }

  const normalized = transcript.replace(/\s+/g, ' ').trim();
  return normalized.length > 80 ? `${normalized.slice(0, 80)}…` : normalized;
}
