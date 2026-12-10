import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { runAgent } from '../agent';
import { defaultSettings, mobileSettingsSchema, type MobileSettings } from '../settings';
import { chatReply } from './model-stream';

const rpcRequestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.number().optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
}).passthrough();

async function withServer<T>(
  handler: (request: Request) => Response | Promise<Response>,
  run: (url: string) => Promise<T>,
): Promise<T> {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: handler });
  try {
    return await run(`http://127.0.0.1:${server.port}`);
  } finally {
    await server.stop(true);
  }
}

function errorFrom<T>(promise: Promise<T>): Promise<Error> {
  return promise.then(
    () => { throw new Error('Expected the request to fail.'); },
    error => {
      if (error instanceof Error) return error;
      throw new Error('The request failed without an Error object.');
    },
  );
}

function agentSettings(providerUrl: string, mcpUrl: string): MobileSettings {
  return {
    ...defaultSettings,
    agentEnabled: true,
    agentEndpoint: `${providerUrl}/v1/chat/completions`,
    agentModel: 'test-model',
    agentKey: 'provider-secret',
    allowInsecureHTTP: true,
    mcpServers: [{
      id: 'test-mcp',
      name: 'Test Tools',
      endpoint: `${mcpUrl}/mcp`,
      token: 'mcp-secret',
      enabled: true,
    }],
  };
}

type MCPFixtureState = {
  sessionId: string;
  calls: Array<{ name: string; arguments: Record<string, unknown> }>;
  closes: number;
  lists: number;
};

function agentMCPHandler(state: MCPFixtureState) {
  return async (request: Request): Promise<Response> => {
    if (request.headers.get('authorization') !== 'Bearer mcp-secret') return new Response(null, { status: 401 });
    const hasSession = request.headers.get('mcp-session-id') === state.sessionId;
    if (request.method === 'DELETE') {
      if (!hasSession) return new Response(null, { status: 404 });
      state.closes++;
      return new Response(null, { status: 202 });
    }

    const body = rpcRequestSchema.parse(await request.json());
    if (body.method !== 'initialize' && !hasSession) return new Response(null, { status: 404 });
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (body.id === undefined) return Response.json({ error: 'Expected a JSON-RPC request id.' }, { status: 400 });
    if (body.method === 'initialize') {
      return Response.json({
        jsonrpc: '2.0', id: body.id,
        result: { protocolVersion: '2025-11-25', capabilities: { tools: {} } },
      }, { headers: { 'Mcp-Session-Id': state.sessionId } });
    }
    if (body.method === 'tools/list') {
      state.lists++;
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { tools: [{
        name: 'search',
        description: 'Search user documents',
        inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      }] } });
    }
    if (body.method === 'tools/call') {
      const params = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()) }).parse(body.params);
      state.calls.push(params);
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'A matching document was found.' }] } });
    }
    return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Unknown method' } });
  };
}

function newMCPFixtureState(sessionId = 'agent-session'): MCPFixtureState {
  return { sessionId, calls: [], closes: 0, lists: 0 };
}

const modelRequestSchema = z.object({
  model: z.string(),
  messages: z.array(z.object({
    role: z.string(),
    content: z.unknown(),
    tool_call_id: z.string().optional(),
  }).passthrough()),
  tools: z.array(z.object({ type: z.literal('function'), function: z.object({
    name: z.string(), description: z.string().optional(),
  }).passthrough() })).optional(),
}).passthrough();

function searchCall(name: string | undefined, id = 'call-search-1', query = 'quarterly plan'): Response {
  if (!name) throw new Error('The model did not receive the search tool.');
  return chatReply({ id, name, arguments: JSON.stringify({ query }) });
}

describe('agent HTTP and MCP flow', () => {
  test('approves an MCP tool call, sends its result back to the model, and returns the continuation', async () => {
    const mcpState = newMCPFixtureState();
    const providerRequests: Array<{ path: string; authorization: string | null; body: z.infer<typeof modelRequestSchema> }> = [];
    const approvals: Array<{ serverName: string; toolName: string; arguments: string }> = [];
    await withServer(request => agentMCPHandler(mcpState)(request), async mcpUrl => {
      await withServer(async request => {
        const body = modelRequestSchema.parse(await request.json());
        providerRequests.push({ path: new URL(request.url).pathname, authorization: request.headers.get('authorization'), body });
        if (providerRequests.length > 1) return chatReply('I found the quarterly plan.');
        return searchCall(body.tools?.[0]?.function.name);
      }, async providerUrl => {
        const { text } = await runAgent({
          transcript: 'Find the quarterly plan.',
          settings: agentSettings(providerUrl, mcpUrl),
          signal: new AbortController().signal,
          fetch: globalThis.fetch,
          onStatus: () => {},
          approve: async approval => {
            approvals.push(approval);
            return true;
          },
        });

        expect(text).toBe('I found the quarterly plan.');
        expect(approvals).toEqual([{ serverName: 'Test Tools', toolName: 'search', arguments: expect.any(String) }]);
        expect(JSON.parse(approvals[0]?.arguments ?? '')).toEqual({ query: 'quarterly plan' });
        // The saved URL is used exactly, whatever path the SDK would build.
        expect(providerRequests.map(item => item.path)).toEqual(['/v1/chat/completions', '/v1/chat/completions']);
        expect(providerRequests.map(item => item.authorization)).toEqual(['Bearer provider-secret', 'Bearer provider-secret']);
        expect(providerRequests[0]?.body.model).toBe('test-model');
        const toolResult = providerRequests[1]?.body.messages.find(message => message.role === 'tool');
        expect(toolResult?.tool_call_id).toBe('call-search-1');
        expect(toolResult?.content).toContain('A matching document was found.');
        expect(mcpState.calls).toEqual([{ name: 'search', arguments: { query: 'quarterly plan' } }]);
        expect(mcpState.closes).toBe(1);
      });
    });
  });

  test('saved auto-approval applies only to that server and leaves another server asking', async () => {
    const allowed = newMCPFixtureState('allowed-session');
    const asking = newMCPFixtureState('asking-session');
    const approvals: string[] = [];
    await withServer(agentMCPHandler(allowed), async allowedUrl => {
      await withServer(agentMCPHandler(asking), async askingUrl => {
        let step = 0;
        await withServer(async request => {
          step++;
          if (step > 2) return chatReply('Done.');
          const body = modelRequestSchema.parse(await request.json());
          const serverName = step === 1 ? 'Test Tools' : 'Other Tools';
          const tool = body.tools?.find(tool => tool.function.description?.includes(serverName));
          return searchCall(tool?.function.name, `call-${step}`, 'plan');
        }, async providerUrl => {
          const base = agentSettings(providerUrl, allowedUrl);
          const settings = mobileSettingsSchema.parse({ ...base, mcpServers: [
            { ...base.mcpServers[0], toolPolicies: { search: 'alwaysAllow' } },
            { ...base.mcpServers[0], id: 'other', name: 'Other Tools', endpoint: `${askingUrl}/mcp` },
          ] });
          await runAgent({ transcript: 'Find a plan.', settings,
            signal: new AbortController().signal, fetch: globalThis.fetch, onStatus: () => {},
            approve: async approval => { approvals.push(approval.serverName); return false; },
          });
          expect(allowed.calls).toEqual([{ name: 'search', arguments: { query: 'plan' } }]);
          expect(asking.calls).toHaveLength(0);
          expect(approvals).toEqual(['Other Tools']);
          expect(allowed.closes).toBe(1);
          expect(asking.closes).toBe(1);
        });
      });
    });
  });

  test('disabled tools are not advertised and a guessed call cannot execute them', async () => {
    const mcp = newMCPFixtureState();
    const advertised: string[] = [];
    let approvals = 0;
    await withServer(agentMCPHandler(mcp), async mcpUrl => {
      let requests = 0;
      await withServer(async request => {
        const body = modelRequestSchema.parse(await request.json());
        advertised.push(...(body.tools ?? []).map(tool => tool.function.name));
        // The model guesses the disabled tool's name without seeing it advertised.
        return ++requests === 1 ? searchCall('mcp_1_0') : chatReply('That tool is unavailable.');
      }, async providerUrl => {
        const base = agentSettings(providerUrl, mcpUrl);
        const settings = mobileSettingsSchema.parse({ ...base, mcpServers: base.mcpServers.map(server => ({
          ...server, toolPolicies: { search: 'disabled' },
        })) });
        const { text } = await runAgent({ transcript: 'Search.', settings,
          signal: new AbortController().signal, fetch: globalThis.fetch, onStatus: () => {},
          approve: async () => { approvals++; return true; },
        });
        expect(text).toBe('That tool is unavailable.');
        expect(mcp.lists).toBe(1);
        expect(advertised).toEqual([]);
        expect(approvals).toBe(0);
        expect(mcp.calls).toHaveLength(0);
      });
    });
  });

  test('cancelling during pending approval prevents the tool call and closes its session', async () => {
    const mcpState = newMCPFixtureState();
    await withServer(request => agentMCPHandler(mcpState)(request), async mcpUrl => {
      await withServer(async request => {
        const body = modelRequestSchema.parse(await request.json());
        return searchCall(body.tools?.[0]?.function.name);
      }, async providerUrl => {
        const controller = new AbortController();
        let approvalStarted = () => {};
        const approvalStartedPromise = new Promise<void>(resolve => { approvalStarted = resolve; });
        let resolveApproval = (_approved: boolean) => {};
        const pendingApproval = new Promise<boolean>(resolve => { resolveApproval = resolve; });
        const run = runAgent({
          transcript: 'Search something.',
          settings: agentSettings(providerUrl, mcpUrl),
          signal: controller.signal,
          fetch: globalThis.fetch,
          onStatus: () => {},
          approve: () => {
            approvalStarted();
            return pendingApproval;
          },
        });

        await approvalStartedPromise;
        controller.abort();
        resolveApproval(true);
        const failure = await errorFrom(run);
        expect(failure.name).toBe('AbortError');
        expect(mcpState.calls).toHaveLength(0);
        expect(mcpState.closes).toBe(1);
      });
    });
  });
});
