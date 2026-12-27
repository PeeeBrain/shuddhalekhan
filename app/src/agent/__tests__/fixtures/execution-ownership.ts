import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { mock } from 'bun:test';
import type { ModelMessage } from 'ai';
import type { AgentRuntimeCallbacks } from '../../runtime';
import type { AppConfig } from '../../../types/ipc';
import type { SidecarEvent } from '../../protocol';
import * as protocol from '../../protocol';

const input = new PassThrough();
Object.defineProperty(process, 'stdin', { value: input });
const events: SidecarEvent[] = [];
const audit: string[] = [];
const changes = new Set<() => void>();
const changed = () => { for (const listener of [...changes]) listener(); };
function until(predicate: () => boolean): Promise<void> {
  if (predicate()) return Promise.resolve();
  return new Promise(resolve => {
    const listener = () => { if (predicate()) { changes.delete(listener); resolve(); } };
    changes.add(listener);
  });
}
const runs: Array<{
  signal: AbortSignal; callbacks: AgentRuntimeCallbacks; history: ModelMessage[];
  resolve: (messages: ModelMessage[] | null) => void;
}> = [];
const closed = new Set<number>();
/** Each command's MCP tool audit, as the registry is handed it. */
const toolAudits: Array<(event: string, payload?: Record<string, unknown>) => void> = [];
mock.module('../../audit', () => ({ AgentAuditStore: class {
  record(_runId: string, event: string) { audit.push(event); }
  forExecution() {
    return { usedComputerUse: false, markComputerUseExecuted() {}, record: (event: string) => { audit.push(event); } };
  }
  close() {}
} }));
mock.module('../../mcp-registry', () => ({ McpRegistry: class {
  async updateConfig() {}
  async settle() { return { connected: 0, enabled: 0 }; }
  createRunSnapshot(record: (event: string, payload?: Record<string, unknown>) => void) {
    toolAudits.push(record);
    const index = runs.length;
    return { tools: {}, close: async () => { closed.add(index); changed(); } };
  }
  async close() {}
} }));
mock.module('../../runtime', () => ({ runAgent: (
  _runId: string, _transcript: string, _config: AppConfig, _tools: unknown,
  signal: AbortSignal, callbacks: AgentRuntimeCallbacks, _apiKey: string | undefined,
  _context: unknown, history: ModelMessage[],
) => new Promise<ModelMessage[] | null>(resolve => {
  runs.push({ signal, callbacks, history, resolve });
  callbacks.onAudit?.('run_started');
  changed();
}) }));
mock.module('../../protocol', () => ({ ...protocol, logSidecar() {}, writeJsonLine: (event: SidecarEvent) => {
  events.push(event);
  changed();
} }));
let memoryRequests = 0;
globalThis.fetch = (async () => { memoryRequests++; throw new Error('Offline.'); }) as unknown as typeof fetch;
await import('../../index');
const send = (message: unknown) => input.write(`${JSON.stringify(message)}\n`);
const provider = { baseUrl: 'http://localhost:11434/v1', model: 'fixture', apiKeyEnvVar: '', auth: 'none' as const };
send({ type: 'config:update', config: { agent: { enabled: true, memoryEnabled: true, provider, mcpServers: [] } } });
const context = { skillsDirectory: 'unused', memory: { revision: 'start', markdown: '' } };
const start = () => send({ type: 'agent:start', agentRunId: 'conversation', transcript: 'Command.', continueFrom: 'conversation', context });
start();
await until(() => runs.length === 1);
const old = runs[0];
start();
await until(() => runs.length === 2);
const current = runs[1];
assert.equal(old.signal.aborted, true);
assert.equal(current.signal.aborted, false);
const eventCount = events.length;
old.callbacks.onStatus('Stale status');
old.callbacks.onFailed('Stale failure');
old.callbacks.onCompleted('Stale answer', [], []);
assert.equal(events.length, eventCount, 'a replaced execution cannot publish into its reply with the same run id');
const request = { serverId: 'mail', toolName: 'send', modelToolName: 'mail__send', arguments: {} };
const auditBefore = audit.length;
assert.equal((await old.callbacks.requestToolApproval(request)).approved, false);
toolAudits[0]!('mcp_tool_execute_result', { serverId: 'mail', toolName: 'send', toolCallId: 'late', durationMs: 5 });
assert.equal(audit.length, auditBefore, 'a replaced command\'s late tool or approval rows cannot land in its reply\'s turn');
const decision = current.callbacks.requestToolApproval(request);
await until(() => events.some(event => event.type === 'approval:requested'));
const approval = events.find(event => event.type === 'approval:requested');
assert.ok(approval?.type === 'approval:requested');
old.callbacks.onCancelled();
const auditCount = audit.length;
old.callbacks.onAudit?.('run_interrupted');
assert.equal(audit.length, auditCount, 'late old interruption cannot terminate the current audit turn');
send({ type: 'approval:decision', agentRunId: 'conversation', approvalId: approval.approvalId, decision: 'approved' });
assert.deepEqual(await decision, { approved: true });
const latestMessages: ModelMessage[] = [{ role: 'assistant', content: 'Latest answer' }];
current.callbacks.onCompleted('Latest answer', [], []);
current.resolve(latestMessages);
await until(() => closed.has(1));
// Both learnings fail, in order: the provider is offline. Only the latest answer is on screen to carry a note.
old.callbacks.learnMemory?.('Earlier command.');
current.callbacks.learnMemory?.('Latest command.');
await until(() => events.some(event => event.type === 'agent:memory-note'));
assert.equal(events.filter(event => event.type === 'memory:status').length, 2);
assert.equal(events.filter(event => event.type === 'agent:memory-note').length, 1, 'an earlier answer in the conversation cannot put its memory note on the latest one');
old.resolve([{ role: 'assistant', content: 'Old answer' }]);
await until(() => closed.has(0));
start();
await until(() => runs.length === 3);
assert.deepEqual(runs[2].history, latestMessages, 'late completion cannot replace the current conversation history');
async function cancel(agentRunId: string): Promise<void> {
  const cursor = events.length;
  send({ type: 'agent:cancel', agentRunId });
  await until(() => events.slice(cursor).some(event => event.type === 'agent:cancelled' && event.agentRunId === agentRunId));
}
send({ type: 'config:update', config: { agent: { enabled: true, memoryEnabled: false, provider, mcpServers: [] } } });
await cancel('old-conversation');
runs[2].callbacks.learnMemory?.('Said while memory was being turned off.');
assert.equal(runs[2].signal.aborted, false, 'cancelling a different run cannot interrupt the active command');
await cancel('conversation');
assert.equal(runs[2].signal.aborted, true, 'the correlated cancellation must abort the running command');
runs[2].resolve(null);
await until(() => closed.has(2));
send({ type: 'sidecar:shutdown' });
await until(() => events.some(event => event.type === 'sidecar:shutdown-complete'));
assert.equal(memoryRequests, 2, 'a command is not sent for learning once memory is off');
console.log('Execution ownership contracts passed');
input.end();
