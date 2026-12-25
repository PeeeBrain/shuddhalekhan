import { DEFAULT_TOOL_POLICY, makeMcpToolPolicyKey, modelToolName } from '@shuddhalekhan/shared/mcp';
import type { Tool } from 'ai';
import type { AgentToolApprovalPolicy, AppConfig, McpServerConfig } from '../types/ipc';
import type { AgentRuntimeCallbacks } from './runtime';
import { getMcpServerConnectionKey } from './mcp-server-config';
import { MCP_REGISTRY_CLOSE_TIMEOUT_MS } from '../shared/agent-timeouts';

type AuditCallback = NonNullable<AgentRuntimeCallbacks['onAudit']>;
type ToolStartedCallback = (tool: { serverId: string; toolName: string; modelToolName: string }) => void;

export interface McpClientConnection {
  tools(): Promise<Record<string, Tool>>;
  close(): Promise<void>;
}

export interface McpClientFactory {
  connect(server: McpServerConfig, oauthTokens?: { access_token: string }): Promise<McpClientConnection>;
}

export interface OAuthRedirectServer {
  start(): Promise<void>;
  close(): Promise<void>;
  tokens(): { access_token: string } | null;
}

export interface OAuthRedirectServerFactory {
  create(server: McpServerConfig): OAuthRedirectServer;
}

export interface SidecarMessageTransporter {
  sendStatus(
    serverId: string,
    status: 'connecting' | 'connected' | 'failed' | 'disconnected',
    message?: string
  ): void;
  sendDiscoveredTools(
    serverId: string,
    tools: Array<{ name: string; description: string; inputSchema?: unknown }>
  ): void;
  log(message: string, error?: unknown): void;
}

export type McpRegistryPorts = {
  mcpClientFactory: McpClientFactory;
  oauthFactory: OAuthRedirectServerFactory;
  transporter: SidecarMessageTransporter;
};

type ManagedServer = {
  config: McpServerConfig;
  client: McpClientConnection;
  rawTools: Record<string, Tool>;
  oauthRedirectServer?: OAuthRedirectServer;
  leaseCount: number;
  state: 'active' | 'retired' | 'closing' | 'closed';
  closed: Promise<void>;
  resolveClosed: () => void;
};

type ConnectionAttempt = {
  connectionKey: string;
  state: 'connecting' | 'retired' | 'connected';
  promise: Promise<void>;
  oauthRedirectServer?: OAuthRedirectServer;
  /** Set by the first settle that waits on this attempt (performance.now, so a clock change cannot extend it); later settles stop waiting for it at this time. A new attempt starts unset, so it gets a fresh budget. */
  settleDeadline?: number;
};

export class McpRegistry {
  private servers = new Map<string, ManagedServer>();
  private pendingConnections = new Map<string, ConnectionAttempt>();
  private allPendingConnections = new Set<ConnectionAttempt>();
  private attemptedConnectionKeys = new Map<string, string>();
  // Enabled-server ids are the keys of this map.
  private desiredServers = new Map<string, McpServerConfig>();
  private toolPolicies = new Map<string, AgentToolApprovalPolicy>();

  constructor(private readonly ports: McpRegistryPorts) {}

  async updateConfig(config: AppConfig): Promise<void> {
    const enabledServers = new Map<string, McpServerConfig>();
    for (const server of config.agent.mcpServers) {
      if (server.enabled) enabledServers.set(server.id, server);
    }
    this.desiredServers = enabledServers;
    for (const serverId of this.attemptedConnectionKeys.keys()) {
      if (!enabledServers.has(serverId)) this.attemptedConnectionKeys.delete(serverId);
    }

    const disconnects: Promise<void>[] = [];
    for (const [serverId, attempt] of this.pendingConnections) {
      const desired = enabledServers.get(serverId);
      if (!desired || getMcpServerConnectionKey(desired) !== attempt.connectionKey) {
        this.pendingConnections.delete(serverId);
        disconnects.push(this.retireAttempt(attempt));
      }
    }
    for (const [serverId, server] of this.servers) {
      const nextConfig = enabledServers.get(serverId);
      if (!nextConfig || getMcpServerConnectionKey(server.config) !== getMcpServerConnectionKey(nextConfig)) {
        disconnects.push(this.disconnect(serverId));
      }
    }
    await Promise.all(disconnects);

    this.toolPolicies = collectToolPolicies(config);

    for (const server of enabledServers.values()) {
      if (this.servers.has(server.id)) {
        this.servers.get(server.id)!.config = server;
        continue;
      }
      this.startConnectionAttempt(server);
    }
  }

  /** Re-establish one enabled server's connection, leaving every other server untouched. */
  async testServer(serverId: string): Promise<void> {
    const server = this.desiredServers.get(serverId);
    if (!server) return;
    if (this.pendingConnections.has(serverId)) return;

    await this.disconnect(serverId);
    this.attemptedConnectionKeys.delete(serverId);
    this.startConnectionAttempt(server);
  }

  /**
   * Holds a command for at most one budget per connection attempt. An attempt that is still connecting when its
   * budget ends keeps running and joins the registry when it connects, so the next command sees it without waiting again.
   */
  async settle(timeoutMs: number): Promise<{ connected: number; enabled: number }> {
    const now = performance.now();
    await Promise.all([...this.pendingConnections.values()].map((attempt) => {
      attempt.settleDeadline ??= now + timeoutMs;
      return waitForSettled([attempt.promise], Math.min(attempt.settleDeadline - now, timeoutMs));
    }));

    let connected = 0;
    for (const serverId of this.desiredServers.keys()) {
      if (this.servers.has(serverId)) connected += 1;
    }
    return { connected, enabled: this.desiredServers.size };
  }

  createRunSnapshot(
    onAudit?: AuditCallback,
    onToolStarted?: ToolStartedCallback
  ): { tools: Record<string, Tool>; close: () => Promise<void> } {
    const policies = new Map(this.toolPolicies);
    const tools: Record<string, Tool> = {};
    const leasedServers = [...this.servers.values()];
    for (const server of leasedServers) server.leaseCount += 1;

    for (const server of leasedServers) {
      const serverId = server.config.id;
      for (const [originalName, toolDef] of Object.entries(server.rawTools)) {
        const policyKey = makeMcpToolPolicyKey(serverId, originalName);
        const policy = policies.get(policyKey) ?? DEFAULT_TOOL_POLICY;
        if (policy === 'disabled') continue;

        const modelName = modelToolName(serverId, originalName);
        tools[modelName] = wrapToolWithPolicy(
          serverId,
          originalName,
          modelName,
          // Server ids are generated, so the display name is what tool search can match a service by.
          toolDef.type === 'provider' ? toolDef
            : { ...toolDef, description: `${server.config.displayName}: ${typeof toolDef.description === 'string' ? toolDef.description : ''}` },
          policy,
          () => this.toolPolicies.get(policyKey),
          onAudit,
          onToolStarted
        );
      }
    }

    let released = false;
    return {
      tools,
      close: async () => {
        if (released) return;
        released = true;
        await Promise.all(leasedServers.map(async (server) => {
          server.leaseCount -= 1;
          if (server.state === 'retired' && server.leaseCount === 0) await this.closeManagedServer(server);
        }));
      },
    };
  }

  async close(timeoutMs = MCP_REGISTRY_CLOSE_TIMEOUT_MS): Promise<void> {
    this.desiredServers.clear();
    const attempts = [...this.allPendingConnections];
    this.pendingConnections.clear();
    const servers = [...this.servers.values()];
    // A run snapshot that never releases (hung tool call) must not stall
    // shutdown past the bounded wait; the job kill remains the backstop.
    await waitForSettled([
      ...attempts.map(attempt => this.retireAttempt(attempt)),
      ...attempts.map(attempt => attempt.promise),
      ...servers.map(server => this.disconnect(server.config.id)),
      ...servers.map(server => server.closed),
    ], timeoutMs);
  }

  private startConnectionAttempt(server: McpServerConfig): void {
    const connectionKey = getMcpServerConnectionKey(server);
    if (this.servers.has(server.id)) return;
    if (this.pendingConnections.get(server.id)?.connectionKey === connectionKey) return;
    if (this.attemptedConnectionKeys.get(server.id) === connectionKey) return;

    this.attemptedConnectionKeys.set(server.id, connectionKey);
    const pending: ConnectionAttempt = {
      connectionKey,
      state: 'connecting',
      promise: Promise.resolve(),
    };
    pending.promise = this.connect(server, pending).finally(() => {
      this.allPendingConnections.delete(pending);
      if (this.pendingConnections.get(server.id) === pending) {
        this.pendingConnections.delete(server.id);
      }
    });
    this.allPendingConnections.add(pending);
    this.pendingConnections.set(server.id, pending);
  }

  private async retireAttempt(attempt: ConnectionAttempt): Promise<void> {
    if (attempt.state !== 'connecting') return;
    attempt.state = 'retired';
    await attempt.oauthRedirectServer?.close().catch(() => undefined);
  }

  private async connect(server: McpServerConfig, attempt: ConnectionAttempt): Promise<void> {
    const { connectionKey } = attempt;
    const retired = () => attempt.state === 'retired';
    this.ports.transporter.sendStatus(server.id, 'connecting');

    let oauthRedirectServer: OAuthRedirectServer | undefined;
    let client: McpClientConnection | undefined;
    try {
      if (server.transport.type === 'http') {
        oauthRedirectServer = this.ports.oauthFactory.create(server);
        attempt.oauthRedirectServer = oauthRedirectServer;
        await oauthRedirectServer.start();
        if (retired()) {
          await oauthRedirectServer.close().catch(() => undefined);
          return;
        }
      }

      client = await this.ports.mcpClientFactory.connect(server, oauthRedirectServer?.tokens() ?? undefined);
      if (retired()) {
        await client.close().catch(() => undefined);
        return;
      }
      const discovered = await this.discoverTools(server, client, attempt);
      client = discovered.client;
      const { rawTools } = discovered;
      // Two attempts can race for one server id when the desired key cycles
      // back (K1 -> K2 -> K1); updateConfig keys pending state by id, so the
      // loser must discard its client instead of overwriting the tracked one.
      const desired = this.desiredServers.get(server.id);
      if (retired() || !desired || getMcpServerConnectionKey(desired) !== connectionKey || this.servers.has(server.id)) {
        await client.close().catch(() => undefined);
        await oauthRedirectServer?.close().catch(() => undefined);
        return;
      }
      let resolveClosed: () => void = () => undefined;
      const closed = new Promise<void>((resolve) => {
        resolveClosed = resolve;
      });
      attempt.state = 'connected';
      this.servers.set(server.id, {
        config: server,
        client,
        rawTools,
        oauthRedirectServer,
        leaseCount: 0,
        state: 'active',
        closed,
        resolveClosed,
      });
      this.ports.transporter.sendDiscoveredTools(
        server.id,
        Object.entries(rawTools).map(([name, tool]) => ({
          name,
          description: typeof tool.description === 'string' ? tool.description : '',
          inputSchema: 'inputSchema' in tool ? tool.inputSchema : undefined,
        }))
      );
      this.ports.transporter.sendStatus(server.id, 'connected');
      this.ports.transporter.log(`MCP server connected: ${server.id} (${server.displayName})`);
    } catch (err) {
      await client?.close().catch(() => undefined);
      await oauthRedirectServer?.close().catch(() => undefined);
      const desired = this.desiredServers.get(server.id);
      if (retired() || !desired || getMcpServerConnectionKey(desired) !== connectionKey) return;
      this.ports.transporter.sendStatus(server.id, 'failed', formatErrorMessage(err));
      this.ports.transporter.log(`MCP server failed: ${server.id}`, err);
    }
  }

  private async discoverTools(
    server: McpServerConfig,
    client: McpClientConnection,
    attempt: ConnectionAttempt
  ): Promise<{ client: McpClientConnection; rawTools: Record<string, Tool> }> {
    try {
      return { client, rawTools: await client.tools() };
    } catch (err) {
      const oauthTokens = attempt.oauthRedirectServer?.tokens();
      if (attempt.state === 'retired' || !oauthTokens?.access_token) throw err;

      await client.close().catch(() => undefined);
      const retriedClient = await this.ports.mcpClientFactory.connect(server, oauthTokens);
      try {
        return { client: retriedClient, rawTools: await retriedClient.tools() };
      } catch (retryError) {
        await retriedClient.close().catch(() => undefined);
        throw retryError;
      }
    }
  }

  private async disconnect(serverId: string): Promise<void> {
    const server = this.servers.get(serverId);
    if (!server) return;

    this.servers.delete(serverId);
    server.state = 'retired';
    this.ports.transporter.sendStatus(serverId, 'disconnected');
    if (server.leaseCount > 0) return;
    await this.closeManagedServer(server);
  }

  private async closeManagedServer(server: ManagedServer): Promise<void> {
    if (server.state === 'closing' || server.state === 'closed') return server.closed;
    server.state = 'closing';
    await server.client.close().catch(() => undefined);
    await server.oauthRedirectServer?.close().catch(() => undefined);
    server.state = 'closed';
    server.resolveClosed();
  }
}

async function waitForSettled(promises: Promise<void>[], timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.allSettled(promises),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(0, timeoutMs));
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function wrapToolWithPolicy(
  serverId: string,
  toolName: string,
  modelToolName: string,
  toolDef: Tool,
  policy: Exclude<AgentToolApprovalPolicy, 'disabled'>,
  /** Current saved policy; lets "Always allow" relax approval mid-run. */
  livePolicy: () => AgentToolApprovalPolicy | undefined,
  onAudit?: AuditCallback,
  onToolStarted?: ToolStartedCallback
): Tool {
  return {
    ...toolDef,
    deferLoading: true,
    // The run snapshot only ever loosens: alwaysAsk becomes alwaysAllow once saved.
    needsApproval: policy === 'alwaysAsk' ? () => livePolicy() !== 'alwaysAllow' : undefined,
    execute: async (args, options) => {
      if (!toolDef.execute) throw new Error(`MCP tool ${serverId}:${toolName} is missing an execute handler.`);

      const startedAt = Date.now();
      onToolStarted?.({ serverId, toolName, modelToolName });
      const { toolCallId } = options;
      onAudit?.('mcp_tool_execute_started', { serverId, toolName, modelToolName, toolCallId, arguments: args });

      try {
        const result = await toolDef.execute(args, options);
        onAudit?.('mcp_tool_execute_result', {
          serverId,
          toolName,
          modelToolName,
          toolCallId,
          durationMs: Date.now() - startedAt,
          result,
        });
        return result;
      } catch (err) {
        onAudit?.('mcp_tool_execute_error', {
          serverId,
          toolName,
          modelToolName,
          toolCallId,
          durationMs: Date.now() - startedAt,
          error: formatToolError(err),
        });
        throw err;
      }
    },
  };
}

function formatErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function formatToolError(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    const record = err as Error & { cause?: unknown };
    return { name: err.name, message: err.message, stack: err.stack, cause: formatUnknownErrorValue(record.cause) };
  }

  return { message: String(err), value: formatUnknownErrorValue(err) };
}

function formatUnknownErrorValue(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;

  const record = value as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  for (const key of ['name', 'message', 'status', 'statusCode', 'responseBody', 'data', 'code']) {
    if (key in record) output[key] = record[key];
  }
  return Object.keys(output).length > 0 ? output : String(value);
}

function collectToolPolicies(config: AppConfig): Map<string, AgentToolApprovalPolicy> {
  const policies = new Map<string, AgentToolApprovalPolicy>();
  for (const server of config.agent.mcpServers) {
    for (const [key, policy] of Object.entries(server.toolPolicies)) policies.set(key, policy);
  }
  return policies;
}
