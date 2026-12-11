import { COMPUTER_USE_SOURCE_ID } from '../shared/computer-use';
import { BROWSER_USE_SOURCE_ID } from '../shared/browser-use';
import { parseModelToolName } from '@shuddhalekhan/shared/mcp';
import type { AuditRunSummary } from '../types/ipc';
import { z } from 'zod';

export interface AuditSummaryEventRow {
  agent_run_id: string;
  event_type: string;
  payload_json: string;
  created_at: string;
}

const INTERRUPTED_RUN_GRACE_MS = 5 * 60 * 1000;
const TERMINAL_EVENT_TYPES = new Set(['run_completed', 'run_failed', 'run_interrupted', 'run_cancelled', 'cancelled']);
const payloadSchema = z.object({
  transcript: z.string().optional(), response: z.string().optional(), error: z.string().optional(),
  serverId: z.string().optional(), toolName: z.string().optional(),
  toolCalls: z.array(z.object({ toolName: z.string().optional() }).nullable()).optional(),
});

export function summarizeAuditEvents(events: AuditSummaryEventRow[], now = Date.now()): AuditRunSummary[] {
  const eventsByRunId = new Map<string, AuditSummaryEventRow[]>();
  for (const event of events) {
    const runId = event.agent_run_id;
    let runEvents = eventsByRunId.get(runId);
    if (!runEvents) {
      runEvents = [];
      eventsByRunId.set(runId, runEvents);
    }
    runEvents.push(event);
  }

  const summaries: AuditRunSummary[] = [];
  const runs = Array.from(eventsByRunId.entries()).sort(([, a], [, b]) => b[0].created_at.localeCompare(a[0].created_at));

  for (const [agentRunId, runEvents] of runs) {
    runEvents.sort((a, b) => a.created_at.localeCompare(b.created_at));
    const firstEvent = runEvents[0];
    if (!firstEvent) continue;

    const summary: AuditRunSummary = {
      agentRunId,
      startedAt: firstEvent.created_at,
      transcript: '',
      status: 'running',
      tools: [],
    };

    const toolsSet = new Set<string>();
    let latestEventAt = firstEvent.created_at;
    let hasTerminalEvent = false;

    for (const event of runEvents) {
      latestEventAt = event.created_at;
      if (TERMINAL_EVENT_TYPES.has(event.event_type)) {
        hasTerminalEvent = true;
      }

      let payload: z.infer<typeof payloadSchema> = {};
      try {
        const parsed = payloadSchema.safeParse(JSON.parse(event.payload_json));
        if (parsed.success) payload = parsed.data;
      } catch {
        // ignore parsing errors
      }

      switch (event.event_type) {
        case 'run_started':
          // A reply starts the same run again: the first command names it, the latest reply sets its status.
          summary.transcript ||= payload.transcript || '';
          summary.status = 'running';
          hasTerminalEvent = false;
          break;
        case 'run_completed':
          summary.status = 'completed';
          summary.response = payload.response;
          break;
        case 'run_failed':
          summary.status = 'failed';
          summary.error = payload.error;
          break;
        case 'run_interrupted':
          summary.status = 'interrupted';
          break;
        // Written only by older versions; existing audit databases still contain them.
        case 'run_cancelled':
        case 'cancelled':
          summary.status = 'cancelled';
          break;
        case 'approval_requested':
        case 'mcp_tool_execute_started':
          if (payload.serverId && payload.toolName) {
            toolsSet.add(`${payload.serverId}.${payload.toolName}`);
          }
          break;
        case 'computer_use_tool_execute':
          if (payload.toolName) toolsSet.add(`${COMPUTER_USE_SOURCE_ID}.${payload.toolName}`);
          break;
        case 'browser_use_tool_execute':
          if (payload.toolName) toolsSet.add(`${BROWSER_USE_SOURCE_ID}.${payload.toolName}`);
          break;
        case 'tool_requests':
          if (Array.isArray(payload.toolCalls)) {
            for (const tc of payload.toolCalls) {
              if (tc && tc.toolName) {
                const { serverId, toolName } = parseModelToolName(tc.toolName);
                if (serverId) {
                  toolsSet.add(`${serverId}.${toolName}`);
                } else {
                  toolsSet.add(tc.toolName);
                }
              }
            }
          }
          break;
      }
    }

    if (!hasTerminalEvent && isStaleInterruptedRun(latestEventAt, now)) {
      summary.status = 'interrupted';
    }

    summary.tools = Array.from(toolsSet);
    summaries.push(summary);
  }

  return summaries;
}

function isStaleInterruptedRun(latestEventAt: string, now: number): boolean {
  const latestTime = new Date(latestEventAt).getTime();
  return Number.isFinite(latestTime) && now - latestTime > INTERRUPTED_RUN_GRACE_MS;
}
