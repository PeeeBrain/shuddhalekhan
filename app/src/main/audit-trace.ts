import { humanizeName, parseModelToolName } from '@shuddhalekhan/shared/mcp';
import { BROWSER_USE_SOURCE_ID } from '../shared/browser-use';
import { COMPUTER_USE_SOURCE_ID } from '../shared/computer-use';
import { z } from 'zod';
import type { AuditStep, AuditToolCall, AuditTurnTrace } from '../types/ipc';
import { splitRun, type AuditSummaryEventRow } from './audit-summary';

const call = z.object({ toolName: z.string(), toolCallId: z.string().optional(), input: z.unknown().optional(), invalid: z.boolean().optional() });
const toolRequests = z.object({ text: z.string().optional(), toolCalls: z.array(call.nullable().catch(null)) });
const toolResults = z.object({ toolResults: z.array(z.object({
  toolName: z.string().optional(), toolCallId: z.string().optional(), isError: z.boolean().optional(),
  // An MCP result in older rows, or a built-in tool's own `{ error }`.
  output: z.object({
    isError: z.boolean().optional(), error: z.string().optional(),
    content: z.array(z.object({ text: z.string().optional() }).catch({})).optional(),
  }).catch({}).optional(),
}).nullable().catch(null)) });
const approvalDecision = z.object({ toolCallId: z.string().optional(), approved: z.boolean(), answered: z.boolean().optional() });
const approvalRequests = z.object({
  approvalRequests: z.array(z.object({ approvalId: z.string(), toolCall: z.object({ toolCallId: z.string() }) }).nullable().catch(null)),
});
const approvalResponses = z.object({ approvalResponses: z.array(z.object({ approvalId: z.string(), approved: z.boolean() }).nullable().catch(null)) });
const execution = z.object({
  // Older rows have no call id.
  toolCallId: z.string().optional(), toolName: z.string().optional(), modelToolName: z.string().optional(), name: z.string().optional(), arguments: z.unknown().optional(),
  durationMs: z.number().optional(), ok: z.boolean().optional(), errorCode: z.string().optional(), site: z.string().optional(),
  approved: z.boolean().optional(), isError: z.boolean().optional(),
  // MCP: the thrown error, and a server's own failure result.
  error: z.object({ message: z.string().optional() }).catch({}).optional(),
  result: z.object({ isError: z.boolean().optional(), content: z.array(z.object({ text: z.string().optional() }).catch({})).optional() }).catch({}).optional(),
});
// Their executions report how each call ended; an older one without a call id must not read as done from its SDK result.
const NATIVE_SOURCES = new Set([BROWSER_USE_SOURCE_ID, COMPUTER_USE_SOURCE_ID]);
const toolStatus = z.object({ tool: z.string(), toolCallId: z.string() });
const usage = z.object({ inputTokens: z.number().optional(), outputTokens: z.number().optional() });

const DETAIL_KEYS = ['query', 'url', 'urls', 'id', 'title', 'name', 'path'];
const DETAIL_CHARS = 80;

/** Each turn of one run with the path it took: what the model said, the tools it called and how each ended. */
export function traceRun(rows: AuditSummaryEventRow[], now = Date.now()): AuditTurnTrace[] {
  return splitRun(rows, now).turns.map(({ rows: turnRows, endedAt: endedAtTime, ...turn }) => {
    const steps: AuditStep[] = [];
    const calls = new Map<string, AuditToolCall>();
    const reused = new Set<string>();
    const settled = new Set<string>();
    const approvalCalls = new Map<string, string>();
    // Only a site the user said no to is denied; one whose approval expired failed.
    const deniedCalls = new Set<string>();
    // Executed but never requested in a finished step: the command stopped while the step's other tools ran.
    const unfinishedStep: AuditToolCall[] = [];
    let approvals = 0;
    let inputTokens = 0;
    let outputTokens = 0;

    const parsed = turnRows.flatMap(row => {
      try { return [{ type: row.event_type, payload: JSON.parse(row.payload_json) as unknown }]; } catch { return []; }
    });
    // Steps first: a step's own tools run before its `tool_requests` row is written at the step's end.
    for (const { type, payload } of parsed) {
      if (type !== 'tool_requests') continue;
      const step = toolRequests.safeParse(payload).data;
      if (!step) continue;
      steps.push({
        ...step.text?.trim() ? { text: step.text.trim() } : {},
        calls: step.toolCalls.flatMap(request => {
          if (!request) return [];
          const entry: AuditToolCall = { label: humanizeName(parseModelToolName(request.toolName).toolName) };
          const detail = describeInput(request.input);
          if (detail) entry.detail = detail;
          if (request.invalid) Object.assign(entry, { state: 'failed', error: 'The agent called it with input it does not accept.' });
          if (request.toolCallId && calls.has(request.toolCallId)) reused.add(request.toolCallId);
          else if (request.toolCallId) calls.set(request.toolCallId, entry);
          return [entry];
        }),
      });
    }
    // Some providers repeat a call id across steps, so its rows cannot say which call they belong to:
    // they go to an entry no step shows, and the calls show no outcome rather than another call's.
    for (const id of reused) calls.set(id, { label: '' });

    for (const { type, payload } of parsed) {
      switch (type) {
        // Tools that report no execution of their own (tool search, skills, and older rows) end here.
        case 'tool_results':
          for (const result of toolResults.safeParse(payload).data?.toolResults ?? []) {
            const entry = result?.toolCallId ? calls.get(result.toolCallId) : undefined;
            if (!entry || entry.state || NATIVE_SOURCES.has(parseModelToolName(result?.toolName ?? '').serverId)) continue;
            const output = result?.output;
            // Older rows after Browser Use or Computer Use kept neither the output nor whether it failed.
            if (output === undefined && result?.isError === undefined) continue;
            const error = output?.isError ? firstLine(output.content?.find(part => part.text?.trim())?.text) ?? 'The tool reported an error.'
              : firstLine(output?.error) ?? (result?.isError ? 'The tool reported an error.' : undefined);
            entry.state = error ? 'failed' : 'done';
            if (error) entry.error = error;
          }
          break;
        case 'tool_approval_requests':
          for (const request of approvalRequests.safeParse(payload).data?.approvalRequests ?? []) {
            if (request) approvalCalls.set(request.approvalId, request.toolCall.toolCallId);
          }
          break;
        case 'tool_approval_responses_sent':
          for (const response of approvalResponses.safeParse(payload).data?.approvalResponses ?? []) {
            const entry = response && calls.get(approvalCalls.get(response.approvalId) ?? '');
            // Its `approved: false` cannot tell a denial from an expiry; each decision row says which.
            if (entry && response.approved) entry.approved = true;
          }
          break;
        // Each decision as it is made, so one taken before the user cancelled the rest of a batch still shows.
        case 'approval_decision': {
          const decision = approvalDecision.safeParse(payload).data;
          if (!decision) break;
          if (decision.approved) approvals += 1;
          else if (decision.answered && decision.toolCallId) deniedCalls.add(decision.toolCallId);
          const entry = decision.toolCallId ? calls.get(decision.toolCallId) : undefined;
          if (!entry) break;
          if (decision.approved) entry.approved = true;
          else if (decision.answered) entry.state = 'denied';
          break;
        }
        case 'mcp_tool_execute_started':
        case 'mcp_tool_execute_result':
        case 'mcp_tool_execute_error':
        case 'browser_use_tool_execute':
        case 'computer_use_tool_execute':
        case 'skill_loaded':
        case 'skill_resource_read': {
          const result = execution.safeParse(payload).data;
          if (!result) break;
          const label = result.modelToolName ? humanizeName(parseModelToolName(result.modelToolName).toolName) : result.toolName && humanizeName(result.toolName);
          // Older versions did not record which call a row belongs to; Raw events still lists it.
          if (!result.toolCallId) break;
          let entry = calls.get(result.toolCallId);
          if (!entry && label) {
            entry = { label };
            const detail = type.startsWith('skill_') ? result.name : describeInput(result.arguments);
            if (detail) entry.detail = detail;
            calls.set(result.toolCallId, entry);
            unfinishedStep.push(entry);
          }
          if (!entry || type === 'mcp_tool_execute_started') break;
          // A second ending for one id: the provider reused it in a step the user stopped before its request was
          // written. Neither call can claim either outcome, so both show none.
          if (settled.has(result.toolCallId) && !reused.has(result.toolCallId)) {
            for (const key of ['state', 'error', 'durationMs', 'approved'] as const) delete entry[key];
            reused.add(result.toolCallId);
            calls.set(result.toolCallId, { label: '' });
            if (label) unfinishedStep.push({ label });
            break;
          }
          settled.add(result.toolCallId);
          if (result.durationMs !== undefined) entry.durationMs = result.durationMs;
          if (result.site) entry.detail = result.site;
          if (result.approved) entry.approved = true;
          const error = type === 'mcp_tool_execute_error' ? firstLine(result.error?.message) ?? 'The tool failed.'
            : result.result?.isError || result.isError ? firstLine(result.error?.message) ?? firstLine(result.result?.content?.find(part => part.text?.trim())?.text) ?? 'The tool reported an error.'
              : result.ok === false ? humanizeName(result.errorCode ?? 'failed') : undefined;
          if (error) {
            entry.state = result.errorCode === 'SITE_NOT_ALLOWED' && deniedCalls.has(result.toolCallId) ? 'denied' : 'failed';
            entry.error = error;
          } else {
            entry.state = 'done';
          }
          break;
        }
        // A browser or desktop call as it started, in case its end was never recorded (taken over or stopped).
        case 'status': {
          const started = toolStatus.safeParse(payload).data;
          if (!started || calls.has(started.toolCallId)) break;
          const entry = { label: humanizeName(started.tool.slice(started.tool.indexOf('.') + 1)) };
          calls.set(started.toolCallId, entry);
          unfinishedStep.push(entry);
          break;
        }
        case 'provider_usage': {
          const tokens = usage.safeParse(payload).data;
          inputTokens += tokens?.inputTokens ?? 0;
          outputTokens += tokens?.outputTokens ?? 0;
          break;
        }
      }
    }

    if (unfinishedStep.length > 0) steps.push({ calls: unfinishedStep });
    // The ending splitRun accepted, not a duplicate one older versions wrote after it.
    const endedAt = turn.status === 'running' ? undefined : Date.parse(endedAtTime ?? turnRows.at(-1)?.created_at ?? '');
    const durationMs = endedAt === undefined ? undefined : endedAt - Date.parse(turn.startedAt);
    return {
      ...turn, steps, approvals, inputTokens, outputTokens,
      ...durationMs !== undefined && Number.isFinite(durationMs) && durationMs >= 0 ? { durationMs } : {},
    };
  });
}

/** The human part of a tool's error: its first line, before any ` | ` details. */
function firstLine(text: string | undefined): string | undefined {
  const line = text?.split('\n')[0].split(' | ')[0].trim();
  if (!line) return undefined;
  return line.length > DETAIL_CHARS * 2 ? `${line.slice(0, DETAIL_CHARS * 2)}…` : line;
}

/** The search, address or name a tool was given, short enough for one line. Browser and desktop inputs are not logged. */
function describeInput(input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const values = input as Record<string, unknown>;
  const lineOf = (value: unknown) => {
    const text = Array.isArray(value) ? value[0] : value;
    return typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  };
  const line = [...DETAIL_KEYS.map(key => values[key]), ...Object.values(values)].map(lineOf).find(Boolean);
  if (!line) return undefined;
  return line.length > DETAIL_CHARS ? `${line.slice(0, DETAIL_CHARS)}…` : line;
}
