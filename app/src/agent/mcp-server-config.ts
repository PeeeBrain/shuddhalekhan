import { COMPUTER_USE_SOURCE_ID } from '../shared/computer-use';
import { BROWSER_USE_SOURCE_ID } from '../shared/browser-use';
import { DEFAULT_TOOL_POLICY, makeMcpToolPolicyKey } from '@shuddhalekhan/shared/mcp';
import type {
  McpHttpOAuthConfig,
  McpServerConfig,
} from '../types/ipc';

export function normalizeMcpServer(server: McpServerConfig): McpServerConfig {
  const discoveredTools = Array.isArray(server.discoveredTools) ? server.discoveredTools : [];
  const toolPolicies = { ...(server.toolPolicies ?? {}) };
  const transport = server.transport.type === 'http'
    ? {
        ...server.transport,
        redirect: server.transport.redirect ?? 'error' as const,
        oauth: normalizeMcpHttpOAuth(server.transport.oauth),
      }
    : server.transport;

  for (const tool of discoveredTools) {
    const key = makeMcpToolPolicyKey(server.id, tool.name);
    if (!toolPolicies[key]) {
      toolPolicies[key] = DEFAULT_TOOL_POLICY;
    }
  }

  return {
    ...server,
    enabled: server.enabled ?? false,
    transport,
    discoveredTools,
    toolPolicies,
  };
}

export function normalizeMcpServers(servers: McpServerConfig[] | undefined): McpServerConfig[] {
  if (!Array.isArray(servers)) return [];

  return servers.filter(server => server.id !== COMPUTER_USE_SOURCE_ID && server.id !== BROWSER_USE_SOURCE_ID).map(normalizeMcpServer);
}

function normalizeMcpHttpOAuth(oauth: McpHttpOAuthConfig | undefined): McpHttpOAuthConfig | undefined {
  if (!oauth) return undefined;
  const clientId = oauth.clientId.trim();
  if (!clientId) return undefined;
  return {
    clientId,
    clientSecretEnvVar: oauth.clientSecretEnvVar.trim(),
    scopes: oauth.scopes.map((scope) => scope.trim()).filter(Boolean),
  };
}

export function getMcpServerConnectionKey(server: McpServerConfig): string {
  return JSON.stringify({
    transport: server.transport,
  });
}
