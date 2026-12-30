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

async function withServers<T>(
  handlers: Array<(request: Request) => Response | Promise<Response>>,
  run: (urls: string[]) => Promise<T>,
): Promise<T> {
  const servers = handlers.map(handler => Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: handler }));
  try {
    return await run(servers.map(server => `http://127.0.0.1:${server.port}`));
  } finally {
    await Promise.all(servers.map(server => server.stop(true)));
  }
}

/** Holds replies to one JSON-RPC method: the reply is produced once `before` resolves, then `after` runs. */
function holdMethod(method: string, before: Promise<void>, after: () => void, handler: (request: Request) => Response | Promise<Response>) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') return handler(request);
    const body = z.object({ method: z.string().optional() }).parse(await request.clone().json());
    if (body.method !== method) return handler(request);
    await before;
    const response = await handler(request);
    after();
    return response;
  };
}

function gate() {
  let open = () => {};
  const opened = new Promise<void>(resolve => { open = resolve; });
  return { open, opened };
}

function multiServerSettings(providerUrl: string, servers: Array<{ name: string; url: string; token?: string }>): MobileSettings {
  return {
    ...agentSettings(providerUrl, servers[0]?.url ?? providerUrl),
    mcpServers: servers.map((server, index) => ({
      id: `mcp-${index}`, name: server.name, endpoint: `${server.url}/mcp`, token: server.token ?? 'mcp-secret', enabled: true,
    })),
  };
}

describe('agent MCP connections', () => {
  test('contacts every enabled server before the first one answers', async () => {
    // The first server holds its initialize reply until the other two have asked. Connecting one server at a time never gets there.
    const othersAsked = gate();
    let asked = 0;
    const countAsk = () => { if (++asked === 2) othersAsked.open(); };
    const states = [newMCPFixtureState('first'), newMCPFixtureState('second'), newMCPFixtureState('third')];
    await withServers([
      async () => chatReply('Done.'),
      holdMethod('initialize', othersAsked.opened, () => {}, agentMCPHandler(states[0]!)),
      holdMethod('initialize', Promise.resolve(), countAsk, agentMCPHandler(states[1]!)),
      holdMethod('initialize', Promise.resolve(), countAsk, agentMCPHandler(states[2]!)),
    ], async ([providerUrl, ...mcpUrls]) => {
      const { text } = await runAgent({
        transcript: 'Find it.',
        settings: multiServerSettings(providerUrl!, mcpUrls.map((url, index) => ({ name: `Server ${index}`, url }))),
        signal: new AbortController().signal,
        fetch: globalThis.fetch,
        onStatus: () => {},
        approve: async () => true,
      });
      expect(text).toBe('Done.');
      expect(states.map(state => state.lists)).toEqual([1, 1, 1]);
    });
  });

  test('tool names and tool order follow the settings when servers answer in reverse', async () => {
    // Server C answers its tool list first, then B, then A: the answers arrive in reverse settings order.
    const cAnswered = gate();
    const bAnswered = gate();
    const states = [newMCPFixtureState('a'), newMCPFixtureState('b'), newMCPFixtureState('c')];
    let advertised: Array<{ name: string; description?: string }> = [];
    await withServers([
      async request => {
        const body = modelRequestSchema.parse(await request.json());
        advertised = (body.tools ?? []).map(tool => ({ name: tool.function.name, description: tool.function.description }));
        return chatReply('Done.');
      },
      holdMethod('tools/list', bAnswered.opened, () => {}, agentMCPHandler(states[0]!)),
      holdMethod('tools/list', cAnswered.opened, bAnswered.open, agentMCPHandler(states[1]!)),
      holdMethod('tools/list', Promise.resolve(), cAnswered.open, agentMCPHandler(states[2]!)),
    ], async ([providerUrl, ...mcpUrls]) => {
      await runAgent({
        transcript: 'Find it.',
        settings: multiServerSettings(providerUrl!, mcpUrls.map((url, index) => ({ name: `Tools ${'ABC'[index]}`, url }))),
        signal: new AbortController().signal,
        fetch: globalThis.fetch,
        onStatus: () => {},
        approve: async () => true,
      });
      expect(advertised.map(tool => tool.name)).toEqual(['mcp_1_0', 'mcp_2_0', 'mcp_3_0']);
      expect(advertised.map(tool => tool.description?.split('.')[0])).toEqual(['Tools A: search', 'Tools B: search', 'Tools C: search']);
    });
  });

  test('one failing server fails the command with its own message and aborts the servers after it', async () => {
    // The first server rejects the token once the second has its request; the second never answers and must be released by the abort.
    const heldArrived = gate();
    const heldAborted = gate();
    let heldRequests = 0;
    const held = async (request: Request): Promise<Response> => {
      heldRequests++;
      const aborted = new Promise<void>(resolve => request.signal.addEventListener('abort', () => resolve(), { once: true }));
      heldArrived.open();
      await aborted;
      heldAborted.open();
      return new Response(null, { status: 499 });
    };
    await withServers([
      async () => chatReply('Done.'),
      holdMethod('initialize', heldArrived.opened, () => {}, agentMCPHandler(newMCPFixtureState('rejecting'))),
      held,
    ], async ([providerUrl, rejectingUrl, heldUrl]) => {
      const settings = multiServerSettings(providerUrl!, [
        { name: 'Rejecting Tools', url: rejectingUrl!, token: 'wrong-secret' },
        { name: 'Held Tools', url: heldUrl! },
      ]);
      const failure = await errorFrom(runAgent({
        transcript: 'Find it.', settings, signal: new AbortController().signal, fetch: globalThis.fetch,
        onStatus: () => {}, approve: async () => true,
      }));
      expect(failure.message).toBe('MCP server "Rejecting Tools": Request failed (HTTP 401). Check the saved credentials.');
      expect(heldRequests).toBe(1);
      await heldAborted.opened;
    });
  });

  test('when two servers fail, the one first in settings order is reported even if the other fails first', async () => {
    // The first server fails only after the second has failed; the run must still blame the first.
    const secondFailed = gate();
    await withServers([
      async () => chatReply('Done.'),
      holdMethod('initialize', secondFailed.opened, () => {}, agentMCPHandler(newMCPFixtureState('first'))),
      holdMethod('initialize', Promise.resolve(), secondFailed.open, agentMCPHandler(newMCPFixtureState('second'))),
    ], async ([providerUrl, firstUrl, secondUrl]) => {
      const settings = multiServerSettings(providerUrl!, [
        { name: 'First Tools', url: firstUrl!, token: 'wrong-secret' },
        { name: 'Second Tools', url: secondUrl!, token: 'wrong-secret' },
      ]);
      const failure = await errorFrom(runAgent({
        transcript: 'Find it.', settings, signal: new AbortController().signal, fetch: globalThis.fetch,
        onStatus: () => {}, approve: async () => true,
      }));
      expect(failure.message).toBe('MCP server "First Tools": Request failed (HTTP 401). Check the saved credentials.');
    });
  });

  test('a server past the 256-tool limit is reported before a later server that fails to connect', async () => {
    // 200 + 100 enabled tools exceed the limit at the second server; the third server's failure is never reached.
    const wideTools = (count: number) => async (request: Request): Promise<Response> => {
      if (request.method === 'DELETE') return new Response(null, { status: 202 });
      const body = rpcRequestSchema.parse(await request.json());
      if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
      const headers = { 'Mcp-Session-Id': `wide-${count}` };
      if (body.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} } } }, { headers });
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { tools: Array.from({ length: count }, (_, index) => ({
        name: `tool_${index}`, inputSchema: { type: 'object', properties: {} },
      })) } }, { headers });
    };
    await withServers([
      async () => chatReply('Done.'),
      wideTools(200),
      wideTools(100),
      agentMCPHandler(newMCPFixtureState('rejecting')),
    ], async ([providerUrl, firstUrl, secondUrl, rejectingUrl]) => {
      const settings = multiServerSettings(providerUrl!, [
        { name: 'Wide A', url: firstUrl! },
        { name: 'Wide B', url: secondUrl! },
        { name: 'Rejecting', url: rejectingUrl!, token: 'wrong-secret' },
      ]);
      const failure = await errorFrom(runAgent({
        transcript: 'Find it.', settings, signal: new AbortController().signal, fetch: globalThis.fetch,
        onStatus: () => {}, approve: async () => true,
      }));
      expect(failure.message).toBe('Too many enabled MCP tools (maximum 256).');
    });
  });

  test('servers on one origin make one request at a time, so a gateway that refuses a second request still serves them all', async () => {
    // Some gateways answer 429 while another request is in flight. Counted where the app sends, so two connects that
    // start together always overlap, however fast the server answers.
    let inflight = 0;
    let refused = 0;
    const states = [newMCPFixtureState('first-gateway'), newMCPFixtureState('second-gateway')];
    const [first, second] = states.map(agentMCPHandler);
    const gateway = Bun.serve({ hostname: '127.0.0.1', port: 0,
      fetch: request => (new URL(request.url).pathname === '/one/mcp' ? first! : second!)(request) });
    const busyGatewayFetch: typeof globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      // Session closes go together and may be refused; only the command's own requests must get through.
      if (new URL(request.url).port !== String(gateway.port) || request.method === 'DELETE') return globalThis.fetch(request);
      if (inflight > 0) { refused++; return new Response(null, { status: 429 }); }
      inflight++;
      try { return await globalThis.fetch(request); }
      finally { inflight--; }
    }, { preconnect: globalThis.fetch.preconnect });
    try {
      await withServers([async () => chatReply('Done.')], async ([providerUrl]) => {
        const settings = multiServerSettings(providerUrl!, [
          { name: 'One', url: `http://127.0.0.1:${gateway.port}/one` },
          { name: 'Two', url: `http://127.0.0.1:${gateway.port}/two` },
        ]);
        const { text } = await runAgent({ transcript: 'Find it.', settings, signal: new AbortController().signal,
          fetch: busyGatewayFetch, onStatus: () => {}, approve: async () => true });
        expect(text).toBe('Done.');
        expect(refused).toBe(0);
        expect(states.map(state => state.lists)).toEqual([1, 1]);
      });
    } finally {
      gateway.stop(true);
    }
  });
});
