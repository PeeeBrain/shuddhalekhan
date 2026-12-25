import { describe, expect, it } from 'bun:test';
import { AgentMemoryCommitter } from '../memory-committer';
import type { SidecarEvent } from '../protocol';

describe('memory proposal acknowledgments', () => {
  it('correlates the acknowledgment by both request and run, and releases cancellation', async () => {
    const messages: SidecarEvent[] = [];
    const committer = new AgentMemoryCommitter(event => messages.push(event));
    const controller = new AbortController();
    const request = committer.request('run-1', 'revision-1', [{ previous: null, text: 'The user prefers concise answers.' }], controller.signal);
    const sent = messages[0];
    if (sent.type !== 'memory:propose') throw new Error('Expected a proposal.');
    committer.accept({ type: 'memory:commit-result', requestId: sent.requestId, agentRunId: 'old-run', result: { saved: true } });
    committer.accept({ type: 'memory:commit-result', requestId: 'old-request', agentRunId: 'run-1', result: { saved: true } });
    committer.accept({ type: 'memory:commit-result', requestId: sent.requestId, agentRunId: 'run-1', result: { saved: false, message: 'Memory changed.' } });
    expect(await request).toEqual({ saved: false, message: 'Memory changed.' });
    const cancelled = committer.request('run-2', 'revision-2', [], controller.signal);
    controller.abort();
    expect(await cancelled).toMatchObject({ saved: false, message: expect.stringContaining('interrupted') });
    const count = messages.length;
    expect(await committer.request('run-3', 'revision-3', [], controller.signal)).toMatchObject({ saved: false });
    expect(messages).toHaveLength(count);
  });

  it('proposes a learning that began before an earlier save against the revision that save produced', async () => {
    const messages: SidecarEvent[] = [];
    const committer = new AgentMemoryCommitter(event => messages.push(event));
    const controller = new AbortController();
    const first = committer.request('run-1', 'revision-1', [{ previous: null, text: 'The user prefers Marathi.' }], controller.signal);
    const sent = messages[0];
    if (sent.type !== 'memory:propose') throw new Error('Expected a proposal.');
    committer.accept({ type: 'memory:commit-result', requestId: sent.requestId, agentRunId: 'run-1', result: { saved: true }, revision: 'revision-2' });
    expect(await first).toEqual({ saved: true });
    // A reply's learning started from the same memory: its save must not be refused as changed.
    const second = committer.request('run-1', 'revision-1', [{ previous: null, text: 'The user is called Asha.' }], controller.signal);
    expect(messages[1]).toMatchObject({ type: 'memory:propose', revision: 'revision-2' });
    controller.abort();
    expect(await second).toMatchObject({ saved: false });
  });
});
