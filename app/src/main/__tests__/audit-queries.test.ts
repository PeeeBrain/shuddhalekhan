import { describe, expect, it } from 'bun:test';
import Database from 'better-sqlite3';
import { AGENT_AUDIT_SCHEMA_SQL } from '../../shared/audit-db';
import { queryAuditRuns } from '../audit-queries';

const TOOL_OUTPUT = 'x'.repeat(200_000);

describe('Agent History run list', () => {
  it('lists runs without loading tool output into the main process', () => {
    const db = new Database(':memory:');
    db.exec(AGENT_AUDIT_SCHEMA_SQL);
    const insert = db.prepare('INSERT INTO agent_audit_events (agent_run_id, event_type, payload_json, created_at) VALUES (?, ?, ?, ?)');
    const record = (runId: string, eventType: string, payload: unknown, createdAt: string) =>
      insert.run(runId, eventType, JSON.stringify(payload), createdAt);

    // A finished run whose tool output is stored by the MCP result event and by the tool-results row.
    const done = '2026-01-01T00:00:00.000Z';
    record('done', 'run_started', { transcript: 'find the thing' }, done);
    record('done', 'mcp_tool_execute_started', { serverId: 'docs', toolName: 'search', modelToolName: 'docs__search', toolCallId: 'c1' }, done);
    record('done', 'mcp_tool_execute_result', { serverId: 'docs', toolName: 'search', result: { content: [{ type: 'text', text: TOOL_OUTPUT }] } }, done);
    record('done', 'tool_results', { toolResults: [{ toolName: 'docs__search', toolCallId: 'c1', output: TOOL_OUTPUT }] }, done);
    record('done', 'run_completed', { response: 'Found it.' }, done);

    // A run from long ago that stopped after a tool result: the last row is the tool output, which must still count as the last row.
    const stale = '2020-01-01T00:00:00.000Z';
    record('stale', 'run_started', { transcript: 'check the page' }, stale);
    record('stale', 'mcp_tool_execute_started', { serverId: 'docs', toolName: 'fetch', modelToolName: 'docs__fetch', toolCallId: 'c2' }, stale);
    record('stale', 'mcp_tool_execute_result', { serverId: 'docs', toolName: 'fetch', result: { content: [{ type: 'text', text: TOOL_OUTPUT }] } }, stale);
    record('stale', 'tool_results', { toolResults: [{ toolName: 'docs__fetch', toolCallId: 'c2', output: TOOL_OUTPUT }] }, stale);

    let payloadBytesToMain = 0;
    const reader = {
      prepare(sql: string) {
        const statement = db.prepare(sql);
        return {
          all(...args: string[]) {
            const rows = statement.all(...args) as Record<string, unknown>[];
            for (const row of rows) if (typeof row.payload_json === 'string') payloadBytesToMain += row.payload_json.length;
            return rows;
          },
        };
      },
    };

    const runs = queryAuditRuns(reader);

    // Two 200 KB outputs per run would be over 400 KB; the summary needs only a few hundred bytes of payload.
    expect(payloadBytesToMain).toBeLessThan(10_000);
    expect(runs).toMatchObject([
      { agentRunId: 'stale', transcript: 'check the page', status: 'interrupted', replies: 0, tools: ['docs.fetch'] },
      { agentRunId: 'done', transcript: 'find the thing', status: 'completed', response: 'Found it.', replies: 0, tools: ['docs.search'], startedAt: done },
    ]);
    db.close();
  });
});
