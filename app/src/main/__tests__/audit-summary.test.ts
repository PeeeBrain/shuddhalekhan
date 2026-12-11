import { describe, expect, it } from 'bun:test';
import { summarizeAuditEvents, summarizeRun, type AuditSummaryEventRow } from '../audit-summary';
import type { AuditTurn } from '../../types/ipc';
import { TAKE_OVER_ANSWER } from '../../shared/browser-use';

const NOW = Date.parse('2026-06-25T12:00:00.000Z');

let nextId = 1;
/** Rows for one run, a second apart from `start`, in the order the sidecar writes them. */
function rows(events: Array<[eventType: string, payload?: Record<string, unknown>]>, start = '2026-06-25T10:00:00.000Z', runId = 'run') {
  return events.map(([eventType, payload = {}], index): AuditSummaryEventRow => ({
    id: nextId++,
    agent_run_id: runId,
    event_type: eventType,
    payload_json: JSON.stringify(payload),
    created_at: new Date(Date.parse(start) + index * 1000).toISOString(),
  }));
}

const turnsOf = (events: AuditSummaryEventRow[], now = NOW) => {
  const { status, turns } = summarizeRun(events, now);
  return { status, turns: turns.map(({ startedAt: _, ...turn }) => turn) };
};

describe('summarizeAuditEvents turns', () => {
  const cases: Array<{ name: string; events: Array<[string, Record<string, unknown>?]>; status: string; turns: Array<Omit<AuditTurn, 'startedAt'>> }> = [
    {
      name: 'a single answered command',
      events: [['run_started', { transcript: 'Weather?' }], ['status', { status: 'Thinking...' }], ['run_completed', { response: 'Sunny.' }]],
      status: 'completed',
      turns: [{ transcript: 'Weather?', status: 'completed', response: 'Sunny.' }],
    },
    {
      name: 'every reply keeps its own answer, in order',
      events: [
        ['run_started', { transcript: 'Weather?' }], ['run_completed', { response: 'Which city?' }],
        ['run_started', { transcript: 'Pune.', continuedMessageCount: 2 }], ['run_completed', { response: 'Sunny in Pune.' }],
        ['run_started', { transcript: 'Tomorrow?', continuedMessageCount: 4 }], ['run_completed', { response: 'Rain.' }],
      ],
      status: 'completed',
      turns: [
        { transcript: 'Weather?', status: 'completed', response: 'Which city?' },
        { transcript: 'Pune.', status: 'completed', response: 'Sunny in Pune.' },
        { transcript: 'Tomorrow?', status: 'completed', response: 'Rain.' },
      ],
    },
    {
      // Older versions wrote run_completed without the answer after Browser Use or Computer Use.
      name: 'a later turn with no saved answer leaves earlier answers in place',
      events: [
        ['run_started', { transcript: 'Plan a trip' }], ['run_completed', { response: 'Here is the plan.' }],
        ['run_started', { transcript: 'Check in a browser' }], ['run_completed', { toolSummary: [] }],
      ],
      status: 'completed',
      turns: [
        { transcript: 'Plan a trip', status: 'completed', response: 'Here is the plan.' },
        { transcript: 'Check in a browser', status: 'completed', response: undefined },
      ],
    },
    {
      name: 'a failed reply fails the run but keeps the earlier answer',
      events: [
        ['run_started', { transcript: 'Summarize' }], ['run_completed', { response: 'Done.' }],
        ['run_started', { transcript: 'Shorter' }], ['run_failed', { error: 'Boom | HTTP 500' }],
      ],
      status: 'failed',
      turns: [
        { transcript: 'Summarize', status: 'completed', response: 'Done.' },
        { transcript: 'Shorter', status: 'failed', error: 'Boom | HTTP 500' },
      ],
    },
    {
      name: 'a reply that replaced an unfinished turn marks that turn interrupted',
      events: [
        ['run_started', { transcript: 'First' }], ['status', { status: 'Thinking...' }],
        ['run_started', { transcript: 'Actually, this' }], ['run_completed', { response: 'OK.' }],
      ],
      status: 'completed',
      turns: [
        { transcript: 'First', status: 'interrupted' },
        { transcript: 'Actually, this', status: 'completed', response: 'OK.' },
      ],
    },
    {
      // Cancelled while MCP servers were still connecting: the sidecar records the command with the interruption.
      name: 'a reply stopped before it started is its own interrupted turn',
      events: [
        ['run_started', { transcript: 'Weather?' }], ['run_completed', { response: 'Sunny.' }],
        ['status', { status: 'Some Agent tools are unavailable.' }], ['run_interrupted', { transcript: 'And tomorrow?' }],
      ],
      status: 'interrupted',
      turns: [
        { transcript: 'Weather?', status: 'completed', response: 'Sunny.' },
        { transcript: 'And tomorrow?', status: 'interrupted' },
      ],
    },
    {
      name: 'a command stopped before it started is one turn',
      events: [['status', { status: 'Some Agent tools are unavailable.' }], ['run_interrupted', { transcript: 'Open my mail' }]],
      status: 'interrupted',
      turns: [{ transcript: 'Open my mail', status: 'interrupted' }],
    },
    // Older versions could write a turn's interruption twice on shutdown, in either order.
    ...[[['run_interrupted'], ['run_interrupted', { reason: 'Agent Mode stopped before the run finished.' }]],
      [['run_interrupted', { reason: 'Agent Mode stopped before the run finished.' }], ['run_interrupted']]].map((endings, order) => ({
      name: `an older turn interrupted twice is one turn (${order ? 'shutdown first' : 'its own first'})`,
      events: [['run_started', { transcript: 'Open the site' }], ...endings] as Array<[string, Record<string, unknown>?]>,
      status: 'interrupted',
      turns: [{ transcript: 'Open the site', status: 'interrupted' as const }],
    })),
    // Cancelled, or Agent Mode quit, while MCP servers were connecting: older versions did not record the command.
    ...[{}, { reason: 'Agent Mode stopped before the run finished.' }].map((payload) => ({
      name: `an older reply stopped before it started is a reply whose command was not recorded${'reason' in payload ? ' (on quit)' : ''}`,
      events: [['run_started', { transcript: 'Weather?' }], ['run_completed', { response: 'Sunny.' }], ['run_interrupted', payload]] as Array<[string, Record<string, unknown>?]>,
      status: 'interrupted',
      turns: [{ transcript: 'Weather?', status: 'completed' as const, response: 'Sunny.' }, { transcript: '', status: 'interrupted' as const }],
    })),
    {
      // The card shows a take-over as an answer, which the user can reply to.
      name: 'a take-over before the agent started is that turn\'s answer',
      events: [
        ['run_started', { transcript: 'Weather?' }], ['run_completed', { response: 'Sunny.' }],
        ['run_completed', { response: 'You took over the agent browser.', transcript: 'Book it' }],
      ],
      status: 'completed',
      turns: [{ transcript: 'Weather?', status: 'completed', response: 'Sunny.' }, { transcript: 'Book it', status: 'completed', response: 'You took over the agent browser.' }],
    },
    {
      name: 'an older take-over is the answer the card showed, and a reply stopped before it started follows it',
      events: [
        ['run_started', { transcript: 'Book it' }], ['run_interrupted', { reason: 'The user took over the agent browser.' }],
        ['run_interrupted'],
      ],
      status: 'interrupted',
      turns: [{ transcript: 'Book it', status: 'completed', response: TAKE_OVER_ANSWER }, { transcript: '', status: 'interrupted' }],
    },
    {
      name: 'legacy cancelled rows',
      events: [['run_started', { transcript: 'Cancel me' }], ['run_cancelled', { reason: 'user' }]],
      status: 'cancelled',
      turns: [{ transcript: 'Cancel me', status: 'cancelled' }],
    },
  ];

  for (const { name, events, status, turns } of cases) {
    it(name, () => {
      expect(turnsOf(rows(events))).toEqual({ status, turns });
    });
  }

  it('a last turn that never finished is running while recent and interrupted once stale', () => {
    const events = rows([
      ['run_started', { transcript: 'Weather?' }], ['run_completed', { response: 'Which city?' }],
      ['run_started', { transcript: 'Pune.' }],
    ]);
    expect(turnsOf(events, Date.parse('2026-06-25T10:01:00.000Z')).turns?.at(-1)).toEqual({ transcript: 'Pune.', status: 'running' });
    expect(turnsOf(events, NOW)).toMatchObject({ status: 'interrupted', turns: [{ status: 'completed', response: 'Which city?' }, { status: 'interrupted' }] });
  });

  it('a run with no turn yet is running while recent and interrupted once stale', () => {
    const events = rows([['status', { status: 'Some Agent tools are unavailable.' }]]);
    expect(summarizeRun(events, Date.parse('2026-06-25T10:01:00.000Z'))).toMatchObject({ status: 'running', turns: [] });
    expect(summarizeRun(events, NOW)).toMatchObject({ status: 'interrupted', turns: [] });
  });

  it('follows the order rows were written, not their clock', () => {
    // The clock went back during the command: its answer carries an earlier time than its start.
    const events = rows([['run_started', { transcript: 'Weather?' }], ['run_completed', { response: 'Sunny.' }]]);
    events[1]!.created_at = '2026-06-25T09:59:00.000Z';
    expect(turnsOf(events.reverse())).toEqual({ status: 'completed', turns: [{ transcript: 'Weather?', status: 'completed', response: 'Sunny.' }] });
  });

  it('starts and orders a run by its first command, even when a reply carries an earlier clock', () => {
    const first = rows([['run_started', { transcript: 'Old' }], ['run_completed', { response: 'Done' }]], '2026-06-25T09:30:00.000Z', 'first');
    const second = rows([
      ['run_started', { transcript: 'Weather?' }], ['run_completed', { response: 'Which city?' }],
      ['run_started', { transcript: 'Pune.', continuedMessageCount: 2 }], ['run_completed', { response: 'Sunny.' }],
    ], '2026-06-25T10:00:00.000Z', 'second');
    second[2]!.created_at = second[3]!.created_at = '2026-06-25T09:00:00.000Z';
    const summaries = summarizeAuditEvents([...second, ...first], NOW);
    expect(summaries.map(run => [run.agentRunId, run.startedAt])).toEqual([['second', '2026-06-25T10:00:00.000Z'], ['first', '2026-06-25T09:30:00.000Z']]);
  });

  it('lists each run by its first command and how its latest turn ended, keeping the last answer for search', () => {
    const [summary] = summarizeAuditEvents(rows([
      ['run_started', { transcript: 'Summarize' }], ['run_completed', { response: 'Done.' }],
      ['run_started', { transcript: 'Shorter' }], ['run_failed', { error: 'Boom' }],
    ]), NOW);
    expect(summary).toMatchObject({ transcript: 'Summarize', status: 'failed', error: 'Boom', response: 'Done.', replies: 1 });
  });

  it('orders runs newest first and collects tools from every source', () => {
    const summaries = summarizeAuditEvents([
      ...rows([['run_started', { transcript: 'Old' }], ['run_completed', { response: 'Done' }]], '2026-06-25T09:00:00.000Z', 'old'),
      ...rows([
        ['run_started', { transcript: 'New' }],
        ['approval_requested', { serverId: 'files', toolName: 'write' }],
        ['tool_requests', { toolCalls: [{ toolName: 'shell__grep' }] }],
        ['browser_use_tool_execute', { toolName: 'browser_open', site: 'example.com' }],
        ['run_completed', { response: 'Done' }],
      ], '2026-06-25T10:00:00.000Z', 'new'),
    ], NOW);
    expect(summaries.map(run => run.agentRunId)).toEqual(['new', 'old']);
    expect(summaries[0]?.tools).toEqual(['files.write', 'shell.grep', 'native-browser.browser_open']);
  });
});
