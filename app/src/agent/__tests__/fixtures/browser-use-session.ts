import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { mock } from 'bun:test';
import type { ModelMessage, Tool } from 'ai';
import type { AgentRuntimeCallbacks } from '../../runtime';
import type { SidecarEvent } from '../../protocol';
import * as protocol from '../../protocol';

// Drives the real sidecar over stdin with a stand-in agent-browser: the browser tools reach the model, and the user is
// asked once per site for a browser session, which a reply keeps and a new command starts over.
const input = new PassThrough();
Object.defineProperty(process, 'stdin', { value: input });
const events: SidecarEvent[] = [];
const changes = new Set<() => void>();
const changed = () => { for (const listener of [...changes]) listener(); };
function until(predicate: () => boolean): Promise<void> {
  if (predicate()) return Promise.resolve();
  return new Promise(resolve => {
    const listener = () => { if (predicate()) { changes.delete(listener); resolve(); } };
    changes.add(listener);
  });
}
const runs: Array<{ tools: Record<string, Tool>; callbacks: AgentRuntimeCallbacks; resolve: (messages: ModelMessage[] | null) => void }> = [];
/** `sent` is how many sidecar events went out before the write, so tests can order writes against events. */
const audits: Array<{ agentRunId?: string; eventType: string; payload?: Record<string, unknown>; sent?: number }> = [];
mock.module('../../audit', () => ({ AgentAuditStore: class {
  record(agentRunId: string, eventType: string, payload?: Record<string, unknown>) { audits.push({ agentRunId, eventType, payload, sent: events.length }); }
  forExecution() {
    return { usedComputerUse: false, markComputerUseExecuted() {}, record(eventType: string, payload?: Record<string, unknown>) { audits.push({ eventType, payload }); } };
  }
  close() {}
} }));
/** Held open to keep a command waiting on its MCP servers; counts the commands that reached that wait. */
let settling = Promise.resolve();
let settles = 0;
mock.module('../../mcp-registry', () => ({ McpRegistry: class {
  async updateConfig() {}
  async settle() { settles++; changed(); await settling; return { connected: 0, enabled: 0 }; }
  createRunSnapshot() { return { tools: {}, close: async () => undefined }; }
  async close() {}
} }));
mock.module('../../runtime', () => ({ runAgent: (
  _runId: string, _transcript: string, _config: unknown, tools: Record<string, Tool>,
  _signal: AbortSignal, callbacks: AgentRuntimeCallbacks,
) => new Promise<ModelMessage[] | null>(resolve => {
  runs.push({ tools, callbacks, resolve });
  changed();
}) }));
mock.module('../../protocol', () => ({ ...protocol, logSidecar() {}, writeJsonLine: (event: SidecarEvent) => {
  events.push(event);
  changed();
} }));

const dir = mkdtempSync(join(tmpdir(), 'browser-use-session-'));
const executable = join(dir, 'agent-browser');
writeFileSync(executable, `#!${process.execPath}\nimport ${JSON.stringify(join(import.meta.dir, 'browser-use-server.ts'))};\n`, { mode: 0o700 });
await import('../../index');
const send = (message: unknown) => input.write(`${JSON.stringify(message)}\n`);
const provider = { baseUrl: 'http://localhost:11434/v1', model: 'fixture', apiKeyEnvVar: '', auth: 'none' as const };
const browserUse = { executable, profileDirectory: join(dir, 'profile'), chromeExecutable: executable };
const configure = (enabled: boolean) => send({
  type: 'config:update', config: { agent: { enabled: true, provider, mcpServers: [], browserUse: { enabled } } }, browserUse,
});

let started = 0;
async function command(continueFrom?: string) {
  const index = runs.length;
  send({ type: 'agent:start', agentRunId: `run-${started++}`, transcript: 'Check the site.', ...(continueFrom ? { continueFrom } : {}) });
  await until(() => runs.length > index);
  const run = runs[index];
  const options = { toolCallId: 'call', messages: [], abortSignal: new AbortController().signal, context: {} };
  return {
    ...run,
    /** Calls a browser tool, answering a site approval when one is asked; returns the result and the site asked about. */
    async call(name: string, args: unknown, decision: 'approved' | 'denied' = 'approved') {
      const cursor = events.length;
      const execute = run.tools[`native-browser__${name}`]?.execute;
      assert.ok(execute, `${name} reaches the model`);
      const result = Promise.resolve(execute(args, options)).then(String);
      const asked = await Promise.race([
        result.then(() => undefined),
        until(() => events.slice(cursor).some(event => event.type === 'approval:requested')).then(() => true),
      ]);
      const approval = events.slice(cursor).find(event => event.type === 'approval:requested');
      if (asked && approval?.type === 'approval:requested') {
        send({ type: 'approval:decision', agentRunId: approval.agentRunId, approvalId: approval.approvalId, decision });
      }
      return { result: await result, site: approval?.type === 'approval:requested' ? approval.site : undefined };
    },
    finish() {
      run.callbacks.onCompleted('Done.', [], []);
      run.resolve([{ role: 'assistant', content: 'Done.' }]);
    },
  };
}

try {
  configure(false);
  const off = await command();
  assert.equal(Object.keys(off.tools).some(name => name.startsWith('native-browser__')), false, 'Browser Use off offers no browser tools');
  off.finish();

  configure(true);
  const first = await command();
  assert.equal((await first.call('browser_read_page', {})).site, undefined, 'a page of no site never asks');
  const opened = await first.call('browser_open', { url: 'https://www.github.com/login' });
  assert.equal(opened.site, 'github.com', 'the first use of a site asks for that site, without www');
  assert.match(opened.result, /github\.com\/login/);
  assert.doesNotMatch(opened.result, /lifecycle/, 'helper bookkeeping never reaches the model');
  const read = await first.call('browser_read_page', {});
  assert.equal(read.site, undefined, 'an allowed site does not ask again');
  assert.match(read.result, /Page at https:\/\/www\.github\.com\/login/);
  assert.equal((await first.call('browser_open', { url: 'https://gist.github.com/' })).site, undefined, 'an allowed site covers its subdomains');
  const denied = await first.call('browser_open', { url: 'https://example.org/' }, 'denied');
  assert.equal(denied.site, 'example.org');
  assert.match(denied.result, /^SITE_NOT_ALLOWED:/);
  const decision = [...audits].reverse().find(audit => audit.eventType === 'approval_decision')?.payload;
  assert.equal(decision?.toolCallId, 'call', 'History can show which call the user denied the site for');
  assert.equal(decision?.answered, true);
  assert.equal((await first.call('browser_open', { url: 'https://example.org/' }, 'denied')).site, 'example.org', 'a declined site asks again rather than being remembered');
  assert.match((await first.call('browser_click', { ref: 'e1' })).result, /Clicked @e1/, 'a ref copied as the page read prints it still names the element');
  const closedTab = await first.call('browser_click', { ref: 'e8' });
  assert.match(closedTab.result, /^SITE_UNKNOWN:/, 'a step that closed its tab cannot vouch for its site');
  assert.match((await first.call('browser_read_page', {})).result, /Page at/, 'and the browser session goes on');
  // A step that moves the page off its allowed site returns nothing from it.
  const clicked = await first.call('browser_click', { ref: 'e9' });
  assert.equal(clicked.site, undefined);
  assert.match(clicked.result, /^SITE_CHANGED: This step ran, and the page moved to example\.com/);
  // A page that moves on while its card waits is not covered by approving the site it was on.
  const moved = await first.call('browser_read_page', {});
  assert.equal(moved.site, 'example.com');
  assert.match(moved.result, /^SITE_CHANGED:/);
  assert.match((await first.call('browser_open', { url: 'https://github.com/slow' })).result, /^The page opened but was still loading/, 'a page that never fires load is open, not failed');
  first.finish();

  const reply = await command('run-1');
  assert.equal((await reply.call('browser_read_page', {})).site, undefined, 'a reply continues in the same browser, with its sites still allowed');
  reply.finish();

  const fresh = await command();
  assert.equal(events.some(event => event.type === 'browser:closed'), true, 'a new command closes the previous browser session');
  assert.equal((await fresh.call('browser_open', { url: 'https://github.com/' })).site, 'github.com', 'a new browser session asks again');
  fresh.finish();

  // The loop's tool timeout ends a call still waiting on a site approval; its card goes with it.
  const slow = await command();
  let cursor = events.length;
  const timedOut = new AbortController();
  const waiting = Promise.resolve(slow.tools['native-browser__browser_open']!.execute!({ url: 'https://example.net/' },
    { toolCallId: 'call', messages: [], abortSignal: timedOut.signal, context: {} })).then(String);
  await until(() => events.slice(cursor).some(event => event.type === 'approval:requested'));
  timedOut.abort();
  assert.match(await waiting, /^SITE_NOT_ALLOWED:/);
  assert.equal(events.slice(cursor).some(event => event.type === 'agent:status' && event.status === 'Tool approval expired.'), true,
    'an approval outliving its call is withdrawn');

  // Nor is one the loop gave up on while it waited behind another approval.
  cursor = events.length;
  const other = slow.callbacks.requestToolApproval({ serverId: 'files', toolName: 'write', modelToolName: 'files__write', arguments: {} });
  await until(() => events.slice(cursor).some(event => event.type === 'approval:requested'));
  const gaveUp = new AbortController();
  const decisionsBefore = audits.filter(audit => audit.eventType === 'approval_decision').length;
  const queued = Promise.resolve(slow.tools['native-browser__browser_open']!.execute!({ url: 'https://example.net/' },
    { toolCallId: 'call', messages: [], abortSignal: gaveUp.signal, context: {} })).then(String);
  await new Promise(resolve => setImmediate(resolve)); // flushes the call into the approval queue (its helper is already up)
  gaveUp.abort();
  assert.match(await queued, /^SITE_NOT_ALLOWED:/, 'it ends without waiting for the card ahead of it');
  const gaveUpDecisions = audits.filter(audit => audit.eventType === 'approval_decision').slice(decisionsBefore).map(audit => audit.payload);
  assert.deepEqual(gaveUpDecisions.map(decision => [decision?.toolCallId, decision?.approved, decision?.answered]), [['call', false, undefined]],
    'History reads a call that never asked as unanswered, not denied');
  const shown = events.slice(cursor).find(event => event.type === 'approval:requested');
  assert.ok(shown?.type === 'approval:requested');
  send({ type: 'approval:decision', agentRunId: shown.agentRunId, approvalId: shown.approvalId, decision: 'denied' });
  await other;
  assert.equal(events.slice(cursor).filter(event => event.type === 'approval:requested').length, 1, 'the abandoned call never asks');

  // Taking over ends the command as an answer; the reply continues in the same browser with its sites.
  assert.equal((await slow.call('browser_open', { url: 'https://github.com/' })).site, 'github.com');
  send({ type: 'browser:take-over' });
  await until(() => events.some(event => event.type === 'agent:completed' && event.agentRunId === 'run-4'));
  slow.resolve(null);
  const resumed = await command('run-4');
  assert.equal((await resumed.call('browser_read_page', {})).site, undefined, 'a reply after a take-over keeps the session');

  // A cancelled command's browser finishes closing before the next command opens one on the same profile.
  cursor = events.length;
  send({ type: 'agent:cancel', agentRunId: 'run-5' });
  resumed.resolve(null);
  const next = await command();
  await next.call('browser_open', { url: 'https://github.com/' });
  const order = events.slice(cursor).map(event => event.type).filter(type => type === 'browser:closed' || type === 'approval:requested');
  assert.deepEqual(order, ['browser:closed', 'approval:requested'], 'the old browser is closed before the new one asks for a site');
  next.finish();

  // Removing a helper stops only its own feature.
  cursor = events.length;
  send({ type: 'config:update', config: { agent: { enabled: true, provider, mcpServers: [], browserUse: { enabled: true } } }, browserUse,
    nativeCloseRequestId: crypto.randomUUID() });
  await until(() => events.slice(cursor).some(event => event.type === 'native:closed'));
  assert.equal(events.slice(cursor).some(event => event.type === 'browser:closed'), false, 'removing Computer Use keeps the browser');
  cursor = events.length;
  send({ type: 'config:update', config: { agent: { enabled: true, provider, mcpServers: [], browserUse: { enabled: false } } },
    nativeCloseRequestId: crypto.randomUUID() });
  await until(() => events.slice(cursor).some(event => event.type === 'native:closed'));
  assert.deepEqual(events.slice(cursor).map(event => event.type).filter(type => type.endsWith(':closed')), ['browser:closed', 'native:closed'],
    'removing Browser Use answers only once its browser has closed');


  // Dismissing while a take-over waits behind a stuck call closes the browser instead of deadlocking.
  configure(true);
  const stuck = await command();
  await stuck.call('browser_open', { url: 'https://github.com/hang' });
  cursor = events.length;
  const reading = Promise.resolve(stuck.tools['native-browser__browser_read_page']!.execute!({},
    { toolCallId: 'call', messages: [], abortSignal: new AbortController().signal, context: {} })).then(String);
  send({ type: 'browser:take-over' });
  await until(() => events.some(event => event.type === 'agent:completed' && event.agentRunId === 'run-7'));
  stuck.resolve(null);
  send({ type: 'browser:close' });
  await until(() => events.slice(cursor).some(event => event.type === 'browser:closed'));
  assert.match(await reading, /^BROWSER_USE_FAILED:/);

  // Taking over while a reply still waits on its MCP servers ends that reply instead of hiding the browser under the user.
  const answered = await command();
  await answered.call('browser_open', { url: 'https://github.com/' });
  answered.finish();
  let connect = () => {};
  settling = new Promise(resolve => { connect = resolve; });
  const settled = settles;
  send({ type: 'agent:start', agentRunId: `run-${started++}`, transcript: 'Check the site.', continueFrom: 'run-8' });
  await until(() => settles > settled);
  send({ type: 'browser:take-over' });
  await until(() => events.some(event => event.type === 'agent:completed' && event.agentRunId === 'run-9'));
  connect();

  // Turning Browser Use off while a new command waits for the old browser to close leaves that command without one.
  const open = await command();
  await open.call('browser_open', { url: 'https://github.com/' });
  open.finish();
  const offIndex = runs.length;
  send({ type: 'agent:start', agentRunId: `run-${started++}`, transcript: 'Check the site.' });
  await new Promise(resolve => setImmediate(resolve)); // the command now waits for the previous browser to close
  send({ type: 'config:update', config: { agent: { enabled: true, provider, mcpServers: [], browserUse: { enabled: false } } },
    nativeCloseRequestId: crypto.randomUUID() });
  await until(() => runs.length > offIndex);
  assert.equal(Object.keys(runs[offIndex]!.tools).some(name => name.startsWith('native-browser__')), false,
    'a browser being removed is not reopened');

  // A browser whose helper fails to close it is still closed through the helper's command line.
  configure(true);
  const stubborn = await command();
  await stubborn.call('browser_open', { url: 'https://github.com/close-fails' });
  stubborn.finish();
  const cliCloses = () => existsSync(join(dir, 'cli-closes')) ? readFileSync(join(dir, 'cli-closes'), 'utf8').length : 0;
  const closesBefore = cliCloses();
  cursor = events.length;
  send({ type: 'browser:close' });
  await until(() => events.slice(cursor).some(event => event.type === 'browser:closed'));
  assert.equal(cliCloses(), closesBefore + 1);

  // Shutting down while a command still waits on its MCP servers ends it where History hears of it.
  settling = new Promise(() => {});
  const settledBefore = settles;
  const stopped = `run-${started++}`;
  send({ type: 'agent:start', agentRunId: stopped, transcript: 'Check the site.' });
  await until(() => settles > settledBefore);
  send({ type: 'sidecar:shutdown' });
  await until(() => events.some(event => event.type === 'sidecar:shutdown-complete'));
  const cancelled = events.findIndex(event => event.type === 'agent:cancelled' && event.agentRunId === stopped);
  assert.ok(cancelled >= 0, 'History is told the stopped command ended');
  const interrupted = audits.find(audit => audit.agentRunId === stopped && audit.eventType === 'run_interrupted');
  assert.equal(interrupted?.payload?.transcript, 'Check the site.', 'History keeps the stopped command and what was asked');
  assert.ok(interrupted.sent! <= cancelled, 'the ending is saved before History refreshes on it');
  console.log('Browser Use session contracts passed');
} finally {
  rmSync(dir, { recursive: true, force: true });
  input.end();
}
