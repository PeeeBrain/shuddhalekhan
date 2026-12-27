import { isAbsolute } from 'node:path';
import type { AgentProviderConfig, AgentProviderTestResult, AgentStep, AppConfig } from '../types/ipc';
import { z } from 'zod';
import { agentProviderSchema } from '../shared/agent-provider-validation';
import { MEMORY_BYTE_LIMIT, memoryUpdatesSchema, type AgentMemoryCommitResult, type AgentMemoryUpdate, type AgentRunContext } from '../shared/agent-context';

export type SidecarReadyEvent = {
  type: 'sidecar:ready';
  protocolVersion: 1;
};

export type SidecarShutdownCompleteEvent = {
  type: 'sidecar:shutdown-complete';
};

export type McpServerStatusEvent = {
  type: 'mcp:server-status';
  serverId: string;
  status: 'connected' | 'connecting' | 'disconnected' | 'failed';
  message?: string;
};

export type McpToolsDiscoveredEvent = {
  type: 'mcp:tools-discovered';
  serverId: string;
  tools: Array<{
    name: string;
    description: string;
    inputSchema?: unknown;
  }>;
};

export type OAuthOpenUrlEvent = {
  type: 'oauth:open-url';
  serverId: string;
  url: string;
};

export type AgentStatusEvent = {
  type: 'agent:status';
  agentRunId: string;
  status: string;
};

/** The run's steps so far, the last one live. */
export type AgentStepsEvent = {
  type: 'agent:steps';
  agentRunId: string;
  steps: AgentStep[];
};

export type ApprovalRequestedEvent = {
  type: 'approval:requested';
  agentRunId: string;
  approvalId: string;
  serverId: string;
  toolName: string;
  modelToolName: string;
  arguments: unknown;
  expiresAt: string;
  /** Browser Use asks per site: approving lets the agent use this site for the rest of its browser session. */
  site?: string;
};

export type AgentCompletedEvent = {
  type: 'agent:completed';
  agentRunId: string;
  response: string;
  toolSummary: string[];
  /** The steps before the answer. */
  steps: AgentStep[];
};

export type AgentFailedEvent = {
  type: 'agent:failed';
  agentRunId: string;
  error: string;
};

export type AgentCancelledEvent = {
  type: 'agent:cancelled';
  agentRunId: string;
};

export type SidecarEvent =
  | { type: 'native:closed'; requestId: string }
  | { type: 'memory:propose'; agentRunId: string; requestId: string; revision: string; updates: AgentMemoryUpdate[] }
  | { type: 'memory:status'; agentRunId: string; status: string }
  /** Automatic learning finished after its answer; sent only while that answer is the run's latest. */
  | { type: 'agent:memory-note'; agentRunId: string; note: string }
  | { type: 'provider:test-result'; requestId: string; result: AgentProviderTestResult }
  /** The agent browser is open and streams its page on this localhost port; it outlives runs until `browser:closed`. */
  | { type: 'browser:live'; port: number }
  | { type: 'browser:closed' }
  | SidecarReadyEvent
  | SidecarShutdownCompleteEvent
  | McpServerStatusEvent
  | McpToolsDiscoveredEvent
  | OAuthOpenUrlEvent
  | AgentStatusEvent
  | AgentStepsEvent
  | ApprovalRequestedEvent
  | AgentCompletedEvent
  | AgentFailedEvent
  | AgentCancelledEvent;

export type ConfigUpdateMessage = {
  type: 'config:update';
  config: AppConfig;
  agentApiKey?: string;
  computerUseExecutable?: string;
  /** Answers `native:closed` once the native tools this update turns off have stopped (a helper is being removed). */
  nativeCloseRequestId?: string;
  /** Present while Browser Use is on and ready: the pinned agent-browser, the agent's own Chrome profile and the user's Chrome. */
  browserUse?: { executable: string; profileDirectory: string; chromeExecutable: string };
};

export type AgentStartMessage = {
  type: 'agent:start';
  agentRunId: string;
  transcript: string;
  context?: AgentRunContext;
  /** The completed run this command replies to. Ignored unless it is the sidecar's latest conversation. */
  continueFrom?: string;
};

export type AgentCancelMessage = {
  type: 'agent:cancel';
  agentRunId: string;
};

export type McpTestServerMessage = {
  type: 'mcp:test-server';
  serverId: string;
};

export type SidecarShutdownRequestMessage = {
  type: 'sidecar:shutdown';
};

export type ApprovalDecisionMessage = {
  type: 'approval:decision';
  agentRunId: string;
  approvalId: string;
  decision: 'approved' | 'denied';
  message?: string;
};

export type ElectronToSidecarMessage =
  | { type: 'memory:commit-result'; agentRunId: string; requestId: string; result: AgentMemoryCommitResult; memory?: NonNullable<AgentRunContext['memory']> }
  | { type: 'provider:test'; requestId: string; provider: AgentProviderConfig; apiKey?: string }
  | { type: 'provider:cancel-test'; requestId: string }
  /** The user drives the agent browser in a visible window: the running command stops, the browser session stays. */
  | { type: 'browser:take-over' }
  | { type: 'browser:hand-back' }
  /** The answer was dismissed: its browser session ends. */
  | { type: 'browser:close' }
  /** Sent while the transcript is recognized, so the model's first request can reuse a connection. */
  | { type: 'agent:prewarm' }
  | ConfigUpdateMessage
  | AgentStartMessage
  | AgentCancelMessage
  | ApprovalDecisionMessage
  | McpTestServerMessage
  | SidecarShutdownRequestMessage;

export function parseElectronMessage(line: string): ElectronToSidecarMessage | null {
  let parsed: Partial<ElectronToSidecarMessage>;
  try {
    parsed = JSON.parse(line) as Partial<ElectronToSidecarMessage>;
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object') return null;
  switch (parsed.type) {
    case 'provider:test': {
      const result = z.object({
        type: z.literal('provider:test'), requestId: z.string().min(1),
        provider: agentProviderSchema, apiKey: z.string().optional(),
      }).safeParse(parsed);
      return result.success ? result.data : null;
    }
    case 'provider:cancel-test': {
      const result = z.object({ type: z.literal('provider:cancel-test'), requestId: z.string().min(1) }).safeParse(parsed);
      return result.success ? result.data : null;
    }
    case 'memory:commit-result': {
      // `memory` is what a save left behind; the next learning starts from it.
      const result = z.object({ type: z.literal('memory:commit-result'), agentRunId: z.string().min(1), requestId: z.string().min(1),
        result: z.discriminatedUnion('saved', [z.object({ saved: z.literal(true), message: z.string().optional() }), z.object({ saved: z.literal(false), message: z.string() })]),
        memory: z.object({ revision: z.string(), markdown: z.string().max(MEMORY_BYTE_LIMIT) }).optional(),
      }).safeParse(parsed);
      return result.success ? result.data : null;
    }
    case 'agent:start': {
      const result = z.object({ type: z.literal('agent:start'), agentRunId: z.string().min(1), transcript: z.string(), context: z.object({
        skillsDirectory: z.string().min(1), memory: z.object({ revision: z.string(), markdown: z.string().max(MEMORY_BYTE_LIMIT) }).nullable(),
      }).optional(), continueFrom: z.string().min(1).optional() }).safeParse(parsed);
      return result.success ? result.data : null;
    }
    case 'config:update': {
      const absolutePath = z.string().max(4096).refine(path => isAbsolute(path) && !path.includes('\0'));
      const fields = z.object({
        computerUseExecutable: absolutePath.optional(),
        nativeCloseRequestId: z.string().uuid().optional(),
        browserUse: z.object({ executable: absolutePath, profileDirectory: absolutePath, chromeExecutable: absolutePath }).optional(),
      }).safeParse(parsed);
      if (!fields.success || !parsed.config?.agent) return null;
      return { ...parsed, ...fields.data, type: 'config:update', config: parsed.config };
    }
    case 'browser:take-over':
    case 'browser:hand-back':
    case 'browser:close':
    case 'agent:prewarm':
      return { type: parsed.type };
    case 'agent:cancel':
    case 'approval:decision':
    case 'mcp:test-server':
    case 'sidecar:shutdown':
      return parsed as ElectronToSidecarMessage;
    default:
      return null;
  }
}

export function parseMemoryProposal(event: unknown) {
  return z.object({ type: z.literal('memory:propose'), agentRunId: z.string().min(1), requestId: z.string().min(1), revision: z.string(), updates: memoryUpdatesSchema }).safeParse(event);
}

export function writeJsonLine(event: SidecarEvent): void {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

export function logSidecar(message: string, error?: unknown): void {
  const suffix = error ? ` ${error instanceof Error ? error.message : String(error)}` : '';
  process.stderr.write(`[agent-sidecar] ${message}${suffix}\n`);
}
