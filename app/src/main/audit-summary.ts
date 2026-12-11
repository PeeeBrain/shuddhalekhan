import { COMPUTER_USE_SOURCE_ID } from '../shared/computer-use';
import { BROWSER_USE_SOURCE_ID, TAKE_OVER_ANSWER } from '../shared/browser-use';
import { parseModelToolName } from '@shuddhalekhan/shared/mcp';
import type { AuditRunStatus, AuditRunSummary, AuditTurn } from '../types/ipc';
import { z } from 'zod';

export interface AuditSummaryEventRow {
  id: number;
  agent_run_id: string;
  event_type: string;
  payload_json: string;
  created_at: string;
}

const INTERRUPTED_RUN_GRACE_MS = 5 * 60 * 1000;
// Older versions recorded a Browser Use take-over as this interruption; the card showed it as an answer to reply to.
const LEGACY_TAKE_OVER_REASON = 'The user took over the agent browser.';
const payloadSchema = z.object({
  transcript: z.string().optional(), response: z.string().optional(), error: z.string().optional(), reason: z.string().optional(),
  serverId: z.string().optional(), toolName: z.string().optional(),
  toolCalls: z.array(z.object({ toolName: z.string().optional() }).nullable()).optional(),
});

/** The run list: one entry per run, newest first by when the sidecar wrote its first row, without the replies' text. */
export function summarizeAuditEvents(events: AuditSummaryEventRow[], now = Date.now()): AuditRunSummary[] {
  const eventsByRunId = new Map<string, AuditSummaryEventRow[]>();
  for (const event of [...events].sort((a, b) => a.id - b.id)) {
    const runEvents = eventsByRunId.get(event.agent_run_id);
    if (runEvents) runEvents.push(event);
    else eventsByRunId.set(event.agent_run_id, [event]);
  }

  const summaries: AuditRunSummary[] = [];
  for (const [agentRunId, runEvents] of eventsByRunId) {
    const { turns, tools, status } = summarizeRun(runEvents, now);
    const lastTurn = turns.at(-1);
    summaries.push({
      agentRunId,
      // The first row written, so a clock change during a reply cannot move the run before its own command.
      startedAt: runEvents[0].created_at,
      // The first command names the run; the latest turn says how it ended.
      transcript: turns[0]?.transcript ?? '',
      status,
      replies: Math.max(0, turns.length - 1),
      response: [...turns].reverse().find(turn => turn.response)?.response,
      error: lastTurn?.error,
      tools,
    });
  }
  return summaries.reverse();
}

/**
 * One run's turns (the command, then each reply) and the tools it used. Rows are taken in id order, the order the
 * sidecar wrote them, so a clock change mid-run cannot put an answer before its command.
 */
export function summarizeRun(rows: AuditSummaryEventRow[], now = Date.now()): { turns: AuditTurn[]; tools: string[]; status: AuditRunStatus } {
  const { turns, ...run } = splitRun(rows, now);
  return { ...run, turns: turns.map(({ rows: _, endedAt: __, ...turn }) => turn) };
}

/** `summarizeRun`, with each turn's own rows and when its accepted ending was written. Rows before the first turn belong to it. */
export function splitRun(rows: AuditSummaryEventRow[], now = Date.now()) {
  const runEvents = [...rows].sort((a, b) => a.id - b.id);
  const turns: Array<AuditTurn & { rows: AuditSummaryEventRow[]; endedAt?: string }> = [];
  let unclaimed: AuditSummaryEventRow[] = [];
  const toolsSet = new Set<string>();
  // A terminal event settles the running turn. Otherwise it is a turn of its own: a reply stopped before
  // `run_started`. Older versions did not record that reply's command, and could write a turn's interruption
  // twice (its own and a shutdown fallback); only an answered turn can be replied to, so a bare ending after any
  // other is that second copy.
  const settle = (update: Omit<AuditTurn, 'transcript' | 'startedAt'>, event: AuditSummaryEventRow, payload: z.infer<typeof payloadSchema>) => {
    const turn = turns.at(-1);
    if (turn?.status === 'running') Object.assign(turn, update, { endedAt: event.created_at });
    else if (!turn || payload.transcript || turn.status === 'completed') {
      turns.push({ transcript: payload.transcript ?? '', startedAt: event.created_at, endedAt: event.created_at, ...update, rows: [] });
    }
  };

  for (const event of runEvents) {
    let payload: z.infer<typeof payloadSchema> = {};
    try {
      const parsed = payloadSchema.safeParse(JSON.parse(event.payload_json));
      if (parsed.success) payload = parsed.data;
    } catch {
      // ignore parsing errors
    }

    switch (event.event_type) {
      case 'run_started': {
        // A reply starts the same run again as its next turn; a turn it replaced without finishing was interrupted.
        const previous = turns.at(-1);
        if (previous?.status === 'running') previous.status = 'interrupted';
        turns.push({ transcript: payload.transcript ?? '', startedAt: event.created_at, status: 'running', rows: [] });
        break;
      }
      case 'run_completed':
        settle({ status: 'completed', response: payload.response }, event, payload);
        break;
      case 'run_failed':
        settle({ status: 'failed', error: payload.error }, event, payload);
        break;
      case 'run_interrupted':
        if (payload.reason === LEGACY_TAKE_OVER_REASON) settle({ status: 'completed', response: TAKE_OVER_ANSWER }, event, payload);
        else settle({ status: 'interrupted' }, event, payload);
        break;
      // Written only by older versions; existing audit databases still contain them.
      case 'run_cancelled':
      case 'cancelled':
        settle({ status: 'cancelled' }, event, payload);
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
    const turn = turns.at(-1);
    if (turn) {
      turn.rows.push(...unclaimed, event);
      unclaimed = [];
    } else {
      unclaimed.push(event);
    }
  }

  // Nothing recorded for a while: the sidecar stopped without saying how the run ended.
  const latestTime = new Date(runEvents.at(-1)?.created_at ?? '').getTime();
  const stale = Number.isFinite(latestTime) && now - latestTime > INTERRUPTED_RUN_GRACE_MS;
  const lastTurn = turns.at(-1);
  if (lastTurn?.status === 'running' && stale) lastTurn.status = 'interrupted';
  return { turns, tools: Array.from(toolsSet), status: lastTurn?.status ?? (stale ? 'interrupted' : 'running') };
}
