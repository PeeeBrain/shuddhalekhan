// Agent Mode and MCP layer of the per-PR perf check. Runs the built sidecar the way the packaged app does
// (Electron as Node on out/agent/index.js), speaks its JSONL protocol as Electron main would, and connects two
// 30-tool connectors (stdio and HTTP). A stub OpenAI-compatible model searches for lookup_order, calls it on each
// connector, then streams a 40-chunk answer. No display needed.
//   bun scripts/perf/agent.ts <app-dir> <out.json>
// Bytes and counts are deterministic and gate the PR; times, CPU and memory are reported (see report.ts).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { handleMcp } from './mcp-fixture';

const [appArg, out] = process.argv.slice(2);
if (!appArg || !out) throw new Error('usage: agent.ts <app-dir> <out.json>');
const appDir = resolve(appArg);
const ANSWER_CHUNKS = 40;
const TIMEOUT_MS = 30_000;

let modelRequests = 0;
let modelRequestBytes = 0;
let firstModelRequestBytes = 0;
let mcpRequests = 0;
let mcpBytes = 0;
const chunk = (delta: unknown, finish: string | null) =>
  `data: ${JSON.stringify({ id: 'perf', created: 1, model: 'perf', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const model = Bun.serve({
  port: 0,
  async fetch(request) {
    const body = await request.text();
    modelRequests++;
    modelRequestBytes += Buffer.byteLength(body);
    if (modelRequests === 1) firstModelRequestBytes = Buffer.byteLength(body);
    const { messages, tools = [] } = JSON.parse(body) as {
      messages: { tool_calls?: { function: { name: string } }[] }[];
      tools?: { function: { name: string } }[];
    };
    const called = messages.flatMap((message) => message.tool_calls ?? []).map((call) => call.function.name);
    const offered = tools.map((tool) => tool.function.name);
    // With more than a few connector tools the loop defers them behind tool_search, as it does for real users.
    // lookup_order is called once on each connector, so both transports carry a tool call.
    const lookups = called.filter((name) => name.endsWith('lookup_order')).length;
    if (lookups < 2) {
      const lookup = offered.find((name) => name.endsWith('lookup_order') && !called.includes(name));
      const [name, args] = lookup ? [lookup, { id: '42' }]
        : !called.includes('tool_search') && offered.includes('tool_search') ? ['tool_search', { query: 'lookup order' }]
        : [];
      if (!name) throw new Error(`The model was not offered lookup_order on both connectors (offered: ${offered.join(', ')}).`);
      const call = { tool_calls: [{ index: 0, id: `call-${called.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] };
      return new Response(chunk(call, null) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    }
    const words = Array.from({ length: ANSWER_CHUNKS }, (_, i) => chunk({ content: `word${i} ` }, null)).join('');
    return new Response(words + chunk({}, 'stop') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  },
});

// Streamable HTTP in its plain JSON form: every POST is answered in its own response.
const httpMcp = Bun.serve({
  port: 0,
  async fetch(request) {
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    const body = await request.text();
    mcpRequests++;
    mcpBytes += Buffer.byteLength(body);
    const response = handleMcp(JSON.parse(body));
    return response ? Response.json(response) : new Response(null, { status: 202 });
  },
});

const work = mkdtempSync(join(tmpdir(), 'shuddhalekhan-perf-agent-'));
const electron: string = createRequire(join(appDir, 'package.json'))('electron');
const started = performance.now();
const sidecar = Bun.spawn([electron, join(appDir, 'out', 'agent', 'index.js')], {
  stdin: 'pipe', stdout: 'pipe', stderr: 'inherit',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SHUDDHALEKHAN_AUDIT_DIR: work, HOME: work },
});

type Event = { type: string; serverId?: string; status?: string; agentRunId?: string; approvalId?: string; error?: string };
let sidecarBytes = 0;
let sidecarMessages = 0;
const waiters: { match: (event: Event) => boolean; resolve: (event: Event) => void; reject: (error: Error) => void }[] = [];
const fail = (error: Error) => { for (const waiter of waiters.splice(0)) waiter.reject(error); };
const onEvent = (event: Event) => {
  if (event.type === 'agent:failed') return fail(new Error(`Agent run failed: ${event.error}`));
  if (event.type === 'approval:requested') send({ type: 'approval:decision', agentRunId: event.agentRunId, approvalId: event.approvalId, decision: 'approved' });
  for (const waiter of waiters.splice(0)) {
    if (waiter.match(event)) waiter.resolve(event);
    else waiters.push(waiter);
  }
};
const decoder = new TextDecoder();
void (async () => {
  let buffer = '';
  for await (const bytes of sidecar.stdout) {
    sidecarBytes += bytes.byteLength;
    buffer += decoder.decode(bytes, { stream: true });
    for (let newline = buffer.indexOf('\n'); newline >= 0; newline = buffer.indexOf('\n')) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (!line.trim()) continue;
      sidecarMessages++;
      onEvent(JSON.parse(line));
    }
  }
  fail(new Error('The sidecar exited.'));
})();
const send = (message: unknown) => sidecar.stdin.write(`${JSON.stringify(message)}\n`);
const next = (match: (event: Event) => boolean, what: string) => Promise.race([
  new Promise<Event>((resolve, reject) => waiters.push({ match, resolve, reject })),
  Bun.sleep(TIMEOUT_MS).then(() => { throw new Error(`Timed out waiting for ${what}.`); }),
]);

const connector = (id: string, transport: unknown) => ({ id, displayName: `Perf ${id}`, enabled: true, transport, discoveredTools: [], toolPolicies: {} });
const config = {
  agent: {
    enabled: true,
    memoryEnabled: false,
    provider: { kind: 'openai-compatible', baseUrl: `http://127.0.0.1:${model.port}/v1`, model: 'perf', apiKeyEnvVar: '', auth: 'none', reasoning: 'default', allowInsecureHttp: true },
    mcpServers: [
      connector('stdio', { type: 'stdio', command: process.execPath, args: [join(import.meta.dir, 'mcp-fixture.ts')], envVarNames: [] }),
      connector('http', { type: 'http', url: `http://127.0.0.1:${httpMcp.port}/mcp`, redirect: 'error' }),
    ],
  },
};

/** CPU milliseconds and peak resident memory of the sidecar process itself, from /proc (Linux CI). */
function usage(pid: number) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
    const hwm = /VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1];
    return { cpuMs: (Number(stat[11]) + Number(stat[12])) * 10, peakRssMb: Number(hwm) / 1024 };
  } catch {
    return { cpuMs: null, peakRssMb: null };
  }
}

try {
  await next((event) => event.type === 'sidecar:ready', 'sidecar:ready');
  const sidecarReadyMs = performance.now() - started;

  const mcpBefore = [mcpRequests, mcpBytes];
  const configured = performance.now();
  const discovered = new Set<string>();
  // Each connector reports its tools, then its status; the turn's counts start after both.
  const discovery = next((event) => event.type === 'mcp:server-status' && event.status === 'connected'
    && discovered.add(event.serverId!).size === 2, 'both connectors');
  send({ type: 'config:update', config });
  await discovery;
  const mcpDiscoveryMs = performance.now() - configured;

  const [bytesBefore, messagesBefore] = [sidecarBytes, sidecarMessages];
  const turnStarted = performance.now();
  send({ type: 'agent:start', agentRunId: 'perf-run', transcript: 'Where is order 42?' });
  await next((event) => event.type === 'agent:completed', 'agent:completed');
  const agentTurnMs = performance.now() - turnStarted;
  const [turnBytes, turnMessages] = [sidecarBytes - bytesBefore, sidecarMessages - messagesBefore];
  const resources = usage(sidecar.pid);

  send({ type: 'sidecar:shutdown' });
  await next((event) => event.type === 'sidecar:shutdown-complete', 'sidecar:shutdown-complete');

  writeFileSync(out, `${JSON.stringify({
    layer: 'agent',
    metrics: {
      'Model request bytes per turn': { value: modelRequestBytes, unit: 'bytes', gate: true },
      'First model request bytes (prompt + tools)': { value: firstModelRequestBytes, unit: 'bytes', gate: true },
      'Model requests per turn': { value: modelRequests, unit: 'count', gate: true },
      'Sidecar to main bytes per turn': { value: turnBytes, unit: 'bytes', gate: true },
      'Sidecar to main messages per turn': { value: turnMessages, unit: 'count', gate: true },
      'HTTP connector requests (discovery + turn)': { value: mcpRequests - mcpBefore[0], unit: 'count', gate: true },
      'HTTP connector request bytes (discovery + turn)': { value: mcpBytes - mcpBefore[1], unit: 'bytes', gate: true },
      'Sidecar ready': { value: sidecarReadyMs, unit: 'ms' },
      'MCP tools discovered (2 connectors)': { value: mcpDiscoveryMs, unit: 'ms' },
      'Agent turn (2 tool calls + 40-chunk answer)': { value: agentTurnMs, unit: 'ms' },
      'Sidecar CPU': { value: resources.cpuMs, unit: 'ms' },
      'Sidecar peak memory': { value: resources.peakRssMb, unit: 'MB' },
    },
  }, null, 1)}\n`);
} finally {
  sidecar.kill();
  model.stop(true);
  httpMcp.stop(true);
  rmSync(work, { recursive: true, force: true });
}
process.exit(0);
