import { parseModelToolName } from '@shuddhalekhan/shared/mcp';
import { z } from 'zod';
import { COMPUTER_USE_SOURCE_ID } from '../shared/computer-use';
import { BROWSER_USE_SOURCE_ID } from '../shared/browser-use';
import { mkdirSync } from 'fs';
import { dirname } from 'path';
import Database from 'better-sqlite3';
import { SECRET_KEY_PATTERN, redactAgentSecrets } from '../shared/agent-secrets';
import { AGENT_AUDIT_SCHEMA_SQL, resolveAuditDbPath } from '../shared/audit-db';

type AuditPayload = Record<string, unknown>;


const toolListEventKeys = {
  tool_requests: 'toolCalls',
  tool_results: 'toolResults',
  tool_approval_requests: 'approvalRequests',
  tool_approval_responses_sent: 'approvalResponses',
};
const listItem = z.object({
  toolName: z.string().optional(), toolCallId: z.string().optional(), approvalId: z.string().optional(), approved: z.boolean().optional(),
  // The SDK rejected the model's input; the tool never ran.
  invalid: z.boolean().optional(),
  toolCall: z.object({ toolName: z.string(), toolCallId: z.string().optional() }).optional(),
});

// Desktop windows and web pages are the user's private content: their tools' arguments and results stay out of the log.
// The final answer stays in: the user already read it on screen, and History needs it to show how the command ended.
const nativeSources = new Set<unknown>([COMPUTER_USE_SOURCE_ID, BROWSER_USE_SOURCE_ID]);
function isNative(modelName: string | undefined) {
  return modelName !== undefined && nativeSources.has(parseModelToolName(modelName).serverId);
}


export class AgentAuditStore {
  private readonly db: Database.Database;
  private readonly insertEvent: Database.Statement;
  private readonly lastStatusByRunId = new Map<string, string>();
  private isClosed = false;

  constructor(dbPath = resolveAuditDbPath()) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.exec(AGENT_AUDIT_SCHEMA_SQL);
    this.insertEvent = this.db.prepare(
      'INSERT INTO agent_audit_events (agent_run_id, event_type, payload_json, created_at) VALUES (?, ?, ?, ?)'
    );
  }

  forExecution(agentRunId: string, continuedFromComputerUse = false) {
    const nativeApprovals = new Set<string>();
    let executed = false;
    return {
      get usedComputerUse() { return executed; },
      markComputerUseExecuted() { executed = true; },
      record: (eventType: string, payload: AuditPayload = {}) => {
        const privateContent = executed || continuedFromComputerUse;
        switch (eventType) {
          case 'approval_requested':
          case 'approval_decision': {
            if (privateContent || nativeSources.has(payload.serverId)) {
              payload = { ...payload, arguments: undefined, message: undefined };
            }
            break;
          }
          case 'tool_requests':
          case 'tool_results':
          case 'tool_approval_requests':
          case 'tool_approval_responses_sent': {
            const key = toolListEventKeys[eventType];
            const items = payload[key];
            if (!Array.isArray(items)) return;
            // Narration after Browser Use or Computer Use can quote the page or window, so it stays out like their content.
            payload = { ...typeof payload.text === 'string' && !privateContent ? { text: payload.text } : {}, [key]: items.map((item: unknown) => {
              const { data } = listItem.safeParse(item);
              if (!data) return {};
              const name = data.toolCall?.toolName ?? data.toolName;
              const native = isNative(name);
              const { approvalId } = data;
              if (native && approvalId) nativeApprovals.add(approvalId);
              if (privateContent || native || (approvalId !== undefined && nativeApprovals.has(approvalId))) {
                // What a call returned stays out, but not that it failed.
                const output = eventType === 'tool_results' && typeof item === 'object' && item !== null ? (item as { output?: unknown }).output : undefined;
                const failed = typeof output === 'object' && output !== null && ('isError' in output ? output.isError === true : typeof (output as { error?: unknown }).error === 'string');
                return eventType === 'tool_results' ? { ...data, isError: failed } : data;
              }
              if (eventType !== 'tool_results' || typeof item !== 'object' || item === null) return item;
              // The input is in tool_requests; an MCP tool's output is in mcp_tool_execute_result.
              const kept: Record<string, unknown> = { ...item };
              delete kept.input;
              if (name && parseModelToolName(name).serverId) delete kept.output;
              return kept;
            }) };
            break;
          }
          case 'mcp_tool_execute_started':
          case 'mcp_tool_execute_result':
          case 'mcp_tool_execute_error':
            if (privateContent) {
              // How the call ended stays, so History can show it; what it read or was given does not.
              const { serverId, toolName, modelToolName, toolCallId, durationMs, result } = payload;
              const failed = eventType === 'mcp_tool_execute_error' || (typeof result === 'object' && result !== null && 'isError' in result && result.isError === true);
              payload = { serverId, toolName, modelToolName, toolCallId, durationMs, ...failed ? { isError: true } : {} };
            }
            break;
          case 'provider_warnings':
            if (privateContent) return;
            break;
          case 'skill_resource_read':
            // The model may pick the path from window text.
            if (privateContent) payload = { name: payload.name, modelToolName: payload.modelToolName, toolCallId: payload.toolCallId, ...payload.isError ? { isError: true } : {} };
            break;
          case 'run_failed':
            if (privateContent) payload = { error: 'The Agent run failed after Computer Use or Browser Use.' };
            break;
        }
        this.record(agentRunId, eventType, payload);
      },
    };
  }

  record(agentRunId: string, eventType: string, payload: AuditPayload = {}): void {
    if (this.isClosed) return;

    try {
      const sanitized = sanitizeAuditPayload(payload);
      const payloadJson = JSON.stringify(sanitized);
      if (eventType === 'status') {
        const previousStatus = this.lastStatusByRunId.get(agentRunId);
        if (previousStatus === payloadJson) return;
        this.lastStatusByRunId.set(agentRunId, payloadJson);
      }
      if (['run_completed', 'run_failed', 'run_interrupted'].includes(eventType)) {
        this.lastStatusByRunId.delete(agentRunId);
      }

      this.insertEvent.run(agentRunId, eventType, payloadJson, new Date().toISOString());
    } catch (err) {
      console.error('[agent-audit] failed to record audit event', eventType, err);
    }
  }

  close(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    this.db.close();
  }
}


export function sanitizeAuditPayload(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeAuditPayload(item));
  }

  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      output[key] = SECRET_KEY_PATTERN.test(key) ? '[redacted]' : sanitizeAuditPayload(item);
    }
    return output;
  }

  if (typeof value === 'string') {
    return redactAgentSecrets(value);
  }

  return value;
}
