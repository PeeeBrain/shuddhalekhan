import { humanizeName } from '@shuddhalekhan/shared/mcp';
import type { AuditRunSummary } from '../../types/ipc';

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
