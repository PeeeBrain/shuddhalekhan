import { humanizeName } from '@shuddhalekhan/shared/mcp';
import type { AuditRunSummary, AuditTurnTrace } from '../../types/ipc';

export type StatusFilter = 'all' | AuditRunSummary['status'];

export const STATUS_FILTERS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: 'All runs' },
  { value: 'completed', label: 'Completed' },
  { value: 'failed', label: 'Failed' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'interrupted', label: 'Interrupted' },
  { value: 'running', label: 'Running' },
];

/** `mail.send_message` -> "Send message", as the run list shows it. */
export function toolLabel(tool: string): string {
  return humanizeName(tool.split('.').pop() ?? tool);
}

/** Case-insensitive match over the command, the latest answer or error, and the tool names. */
export function filterAuditRuns(runs: AuditRunSummary[], query: string, status: StatusFilter): AuditRunSummary[] {
  const needle = query.trim().toLowerCase();
  return runs.filter((run) =>
    (status === 'all' || run.status === status)
    && (!needle || [run.transcript, run.response ?? '', run.error ?? '', ...run.tools, ...run.tools.map(toolLabel)]
      .some((text) => text.toLowerCase().includes(needle))));
}

/** Provider errors arrive as "message | HTTP 403 | Response: {...}"; lead with the message. */
export function summarizeRunError(error: string): string {
  return error.split(' | ')[0].trim();
}

/** "2.4 s", "1 min 5 s"; nothing when unknown. */
export function formatDuration(ms: number | undefined): string {
  if (ms === undefined) return '';
  // Thresholds on the rounded value, so 59.6 s reads 1 min 0 s rather than 60 s.
  if (Math.round(ms) < 1000) return `${Math.round(ms)} ms`;
  if (Math.round(ms / 100) < 100) return `${(Math.round(ms / 100) / 10).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** A turn's path in one line: "6 tool calls · 2 approvals · 41 s · 120k tokens". */
export function describeTrace(turn: AuditTurnTrace): string {
  const calls = turn.steps.reduce((count, step) => count + step.calls.length, 0);
  const tokens = turn.inputTokens + turn.outputTokens;
  return [
    calls > 0 ? plural(calls, 'tool call') : turn.steps.length > 0 ? plural(turn.steps.length, 'step') : '',
    turn.approvals > 0 ? plural(turn.approvals, 'approval') : '',
    formatDuration(turn.durationMs),
    tokens > 0 ? `${tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : tokens} tokens` : '',
  ].filter(Boolean).join(' · ');
}
