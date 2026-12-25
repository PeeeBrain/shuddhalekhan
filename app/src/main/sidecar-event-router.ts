import type { BrowserWindow } from 'electron';
import type { SidecarEvent } from '../agent/protocol';
import type { McpServerRuntimeStatus, McpStatusSnapshot } from '../types/ipc';
import type { AgentPresenter } from './agent-presentation';
import { COMPUTER_USE_SOURCE_ID } from '../shared/computer-use';
import { BROWSER_USE_SOURCE_ID } from '../shared/browser-use';

interface SidecarEventRouterDeps {
  getSettingsWindow: () => BrowserWindow | null;
  getActiveAgentRunId: () => string | null;
  presenter: AgentPresenter;
  openExternal: (url: string) => Promise<unknown>;
  mergeDiscoveredTools: (serverId: string, tools: Extract<SidecarEvent, { type: 'mcp:tools-discovered' }>['tools']) => void;
  getConfig: () => { agent: { mcpServers: Array<{ id: string; displayName: string }> } };
  recordMcpStatus: (status: McpServerRuntimeStatus) => McpStatusSnapshot;
  onAgentTerminal?: (agentRunId: string) => void;
  onMemoryEvent?: (event: Extract<SidecarEvent, { type: 'memory:propose' | 'memory:status' }>) => void;
  /** The agent browser opened (its stream port) or closed (null); it is not tied to one run. */
  onBrowser?: (port: number | null) => void;
}

type SidecarEventHandler<T extends SidecarEvent['type']> = (event: Extract<SidecarEvent, { type: T }>) => void;
type SidecarEventHandlers = {
  [T in SidecarEvent['type']]?: SidecarEventHandler<T>;
};

export interface SidecarEventRouter {
  handle: (event: SidecarEvent) => void;
}

export function createSidecarEventRouter(deps: SidecarEventRouterDeps): SidecarEventRouter {
  const whenActive = <T extends SidecarEvent & { agentRunId: string }>(handler: (event: T) => void) => (event: T) => {
    if (event.agentRunId !== deps.getActiveAgentRunId()) return;
    handler(event);
  };
  // The sidecar logged how the run ended even after main moved on, so History refreshes either way.
  const whenEnded = <T extends SidecarEvent & { agentRunId: string }>(handler: (event: T) => void) => (event: T) => {
    deps.getSettingsWindow()?.webContents.send('audit:run-updated', event.agentRunId);
    whenActive(handler)(event);
  };

  const handlers: SidecarEventHandlers = {
    'memory:propose': event => deps.onMemoryEvent?.(event),
    'memory:status': event => deps.onMemoryEvent?.(event),
    'browser:live': event => deps.onBrowser?.(event.port),
    'browser:closed': () => deps.onBrowser?.(null),
    'sidecar:ready': () => {
      console.log('Agent sidecar ready');
    },
    'mcp:server-status': (event) => {
      console.log(`MCP server ${event.serverId}: ${event.status}`);
      const snapshot = deps.recordMcpStatus({
        serverId: event.serverId,
        status: event.status,
        ...(event.message !== undefined ? { message: event.message } : {}),
      });
      deps.getSettingsWindow()?.webContents.send('mcp:status-snapshot', snapshot);
    },
    'mcp:tools-discovered': (event) => {
      deps.mergeDiscoveredTools(event.serverId, event.tools);
    },
    'oauth:open-url': (event) => {
      deps.openExternal(event.url).catch((err) => {
        console.error(`Failed to open OAuth URL for ${event.serverId}:`, err);
      });
    },
    'agent:status': whenActive((event) => {
      console.log(`Agent run ${event.agentRunId}: ${event.status}`);
      deps.presenter.status(event.agentRunId, event.status);
      deps.getSettingsWindow()?.webContents.send('audit:run-updated', event.agentRunId);
    }),
    'agent:steps': whenActive((event) => {
      deps.presenter.streaming(event.agentRunId, event.steps);
    }),
    'approval:requested': whenActive((event) => {
      console.log(`Agent run ${event.agentRunId} requested approval for ${event.serverId}:${event.toolName}`);
      // The waiting indicator belongs to the presentation layer; presenters
      // decide whether an explicit status precedes the approval card.
      const mcpServers = deps.getConfig().agent.mcpServers;
      const serverDisplayName = event.serverId === COMPUTER_USE_SOURCE_ID ? 'Computer Use'
        : event.serverId === BROWSER_USE_SOURCE_ID ? 'Browser Use'
        : mcpServers.find((s) => s.id === event.serverId)?.displayName;
      deps.presenter.approval({
        agentRunId: event.agentRunId,
        approvalId: event.approvalId,
        serverId: event.serverId,
        ...(serverDisplayName ? { serverDisplayName } : {}),
        toolName: event.toolName,
        modelToolName: event.modelToolName,
        arguments: event.arguments,
        expiresAt: event.expiresAt,
        ...(event.site ? { site: event.site } : {}),
      });
    }),
    'agent:completed': whenEnded((event) => {
      console.log(`Agent run ${event.agentRunId} completed`);
      deps.presenter.completed(event.agentRunId, event.response, event.toolSummary, event.steps);
      deps.onAgentTerminal?.(event.agentRunId);
    }),
    // Learning finishes after the answer: the note joins that answer's card only while it is still shown.
    'agent:memory-note': event => deps.presenter.memoryNote(event.agentRunId, event.response, event.note),
    'agent:failed': whenEnded((event) => {
      console.error(`Agent run ${event.agentRunId} failed: ${event.error}`);
      deps.presenter.failed(event.agentRunId, event.error);
      deps.onAgentTerminal?.(event.agentRunId);
    }),
    'agent:cancelled': whenEnded((event) => {
      console.log(`Agent run ${event.agentRunId} cancelled`);
      deps.presenter.cancelled(event.agentRunId);
      deps.onAgentTerminal?.(event.agentRunId);
    }),
  };

  return {
    handle(event) {
      const handler = handlers[event.type] as ((event: SidecarEvent) => void) | undefined;
      handler?.(event);
    },
  };
}
