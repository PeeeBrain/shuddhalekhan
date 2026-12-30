import { afterEach, describe, expect, it } from 'bun:test';
import { AgentMemoryLearner } from '../memory-learner';
import type { AppConfig } from '../../types/ipc';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const config = { agent: { provider: {
  kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:1/v1', model: 'test', apiKeyEnvVar: '', auth: 'none', apiMode: 'chat-completions',
} } } as unknown as AppConfig;

/** Answers each learning request through `respond`, given the whole request as text. */
function provider(respond: (request: string) => object[] | Promise<object[]>): void {
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
    const updates = await respond(String(init.body));
    return Response.json({
      id: 'reply', object: 'chat.completion', created: 1, model: 'test',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ updates }) } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
  }) as unknown as typeof fetch;
}

describe('learning after the answer', () => {
  it('a quick reply that corrects a fact replaces it, instead of saving both', async () => {
    const pune = 'The user lives in Pune.';
    const mumbai = 'The user lives in Mumbai.';
    // Like the model: it can only replace a fact it is shown.
    provider(request => request.includes('Mumbai now')
      ? [{ previous: request.includes(pune) ? pune : null, text: mumbai }]
      : [{ previous: null, text: pune }]);
    const proposals: unknown[] = [];
    const learner = new AgentMemoryLearner(event => {
      if (event.type !== 'memory:propose') return;
      proposals.push({ revision: event.revision, updates: event.updates });
      learner.accept({
        type: 'memory:commit-result', agentRunId: event.agentRunId, requestId: event.requestId, result: { saved: true },
        memory: { revision: `after-${proposals.length}`, markdown: `# Memory\n\n- ${event.updates[0]!.text}\n` },
      });
    }, () => {});
    const onNote = () => {};
    learner.use({ revision: 'start', markdown: '' });

    // The reply arrives before the first learning has saved anything.
    learner.learn({ agentRunId: 'run-1', transcript: 'I live in Pune.', config, onNote });
    learner.learn({ agentRunId: 'run-1', transcript: 'I live in Mumbai now.', config, onNote });
    await learner.settled;

    expect(proposals).toEqual([
      { revision: 'start', updates: [{ previous: null, text: pune }] },
      { revision: 'after-1', updates: [{ previous: pune, text: mumbai }] },
    ]);
  });

  it('a new command ends learning from the last answer, while a reply keeps it', async () => {
    let markAsked = () => {};
    const asked = new Promise<void>(resolve => { markAsked = resolve; });
    let release = () => {};
    const released = new Promise<void>(resolve => { release = resolve; });
    provider(async () => { markAsked(); await released; return [{ previous: null, text: 'The user is called Asha.' }]; });
    const saved: string[] = [];
    const learner = new AgentMemoryLearner(event => {
      if (event.type !== 'memory:propose') return;
      saved.push(event.agentRunId);
      learner.accept({ type: 'memory:commit-result', agentRunId: event.agentRunId, requestId: event.requestId, result: { saved: true } });
    }, () => {});
    learner.use({ revision: 'start', markdown: '' });
    learner.learn({ agentRunId: 'run-1', transcript: 'My name is Asha.', config, onNote: () => {} });
    learner.learn({ agentRunId: 'run-2', transcript: 'Call me Asha.', config, onNote: () => {} });
    await asked;

    learner.stop('run-2');
    release();
    await learner.settled;

    expect(saved).toEqual(['run-2']);
  });

  it('nothing queued before memory was cleared can save again, while a command after it can', async () => {
    provider(request => [{ previous: null, text: request.includes('tea now') ? 'The user likes tea.' : 'The user is called Asha.' }]);
    let current = 'before';
    const saved: string[] = [];
    const learner = new AgentMemoryLearner(event => {
      if (event.type !== 'memory:propose') return;
      const accepted = event.revision === current;
      if (accepted) { saved.push(event.updates[0]!.text); current = `after-${saved.length}`; }
      learner.accept({
        type: 'memory:commit-result', agentRunId: event.agentRunId, requestId: event.requestId,
        result: accepted ? { saved: true } : { saved: false, message: 'Memory changed.' },
        ...(accepted ? { memory: { revision: current, markdown: '' } } : {}),
      });
    }, () => {});
    const learn = (transcript: string) => learner.learn({ agentRunId: 'run-1', transcript, config, onNote: () => {} });
    learner.use({ revision: 'before', markdown: '' });
    learn('My name is Asha.');
    learn('Remember, I am Asha.');

    // The user clears memory, then replies: the reply's command starts from the cleared memory.
    current = 'cleared';
    learner.use({ revision: 'cleared', markdown: '' });
    learn('I like tea now.');
    await learner.settled;

    expect(saved).toEqual(['The user likes tea.']);
  });
});
