import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AgentAuditStore, sanitizeAuditPayload } from '../audit';
import { queryAuditRunDetail } from '../../main/audit-queries';
import Database from 'better-sqlite3';

describe('sanitizeAuditPayload', () => {
  it('redacts credential assignments embedded in audit text', () => {
    expect(sanitizeAuditPayload({ text: 'password=hunter2 access_token=private id_token=jwt' }))
      .toEqual({ text: 'password=[redacted] access_token=[redacted] id_token=[redacted]' });
  });

  it('redacts secret-looking keys and bearer values', () => {
    expect(
      sanitizeAuditPayload({
        Authorization: 'Bearer abc.def',
        nested: {
          refresh_token: 'token',
          text: 'use sk-test-value here',
        },
      })
    ).toEqual({
      Authorization: '[redacted]',
      nested: {
        refresh_token: '[redacted]',
        text: 'use [redacted] here',
      },
    });
  });
});

describe('AgentAuditStore', () => {
  it('keeps Computer Use arguments, UI text, and model copies out of SQLite, but keeps the answer the user saw', () => {
    const directory = mkdtempSync(join(tmpdir(), 'agent-audit-'));
    const dbPath = join(directory, 'agent-audit.sqlite');
    const marker = 'private-desktop-fixture-19f1';
    try {
      const store = new AgentAuditStore(dbPath);
      const run = store.forExecution('native-run');
      const toolName = 'native-computer__desktop_set_value';
      const nativeCall = { toolName, toolCallId: 'call', input: { value: marker } };
      const ordinaryCall = { toolName: 'mail__search', input: { query: 'keep-mcp-arguments' } };
      run.record('tool_requests', { toolCalls: [nativeCall, ordinaryCall] });
      run.record('tool_approval_requests', { approvalRequests: [{ approvalId: 'sdk', toolCall: nativeCall }] });
      run.record('tool_approval_responses_sent', { approvalResponses: [{ approvalId: 'sdk', reason: marker }] });
      run.record('approval_requested', { serverId: 'native-computer', arguments: [marker] });
      run.record('approval_decision', { serverId: 'native-computer', approved: false, message: marker });
      run.markComputerUseExecuted();
      run.record('tool_results', { toolResults: [{ ...nativeCall, output: marker }] });
      run.record('mcp_tool_execute_started', { serverId: 'mail', toolName: 'search', arguments: marker });
      run.record('skill_resource_read', { name: 'crm', path: `customers/${marker}.md` });
      run.record('computer_use_tool_execute', { toolName: 'desktop_set_value', ok: true, durationMs: 2, resultBytes: 10 });
      run.record('run_completed', { response: 'Saved the draft.', toolSummary: [] });
      store.close();

      const db = new Database(dbPath, { readonly: true });
      try {
        const { events } = queryAuditRunDetail(db, 'native-run');
        expect(JSON.stringify(events)).not.toContain(marker);
        expect(events.find(event => event.eventType === 'run_completed')?.payload).toEqual({ response: 'Saved the draft.', toolSummary: [] });
        expect(events.find(event => event.eventType === 'tool_requests')?.payload).toEqual({
          toolCalls: [{ toolName, toolCallId: 'call' }, ordinaryCall],
        });
        expect(events.find(event => event.eventType === 'computer_use_tool_execute')?.payload).toMatchObject({
          toolName: 'desktop_set_value', ok: true, resultBytes: 10,
        });
      } finally {
        db.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps the answer of a reply that continues a Browser Use or Computer Use conversation', () => {
    const directory = mkdtempSync(join(tmpdir(), 'agent-audit-'));
    const dbPath = join(directory, 'agent-audit.sqlite');
    try {
      const store = new AgentAuditStore(dbPath);
      store.forExecution('reply-run', true).record('run_completed', { response: 'Fares start at 4,500.', toolSummary: [] });
      store.close();

      const db = new Database(dbPath, { readonly: true });
      try {
        expect(queryAuditRunDetail(db, 'reply-run').events[0]?.payload).toEqual({ response: 'Fares start at 4,500.', toolSummary: [] });
      } finally {
        db.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it('keeps which MCP call failed after Browser Use or Computer Use, without what it returned or what the agent said', () => {
    const directory = mkdtempSync(join(tmpdir(), 'agent-audit-'));
    const dbPath = join(directory, 'agent-audit.sqlite');
    try {
      const store = new AgentAuditStore(dbPath);
      const call = { serverId: 'jira', toolName: 'create_issue', modelToolName: 'jira__create_issue', toolCallId: 'file', durationMs: 90 };
      const audit = store.forExecution('private-run', true);
      audit.record('mcp_tool_execute_result', { ...call, result: { isError: true, content: [{ type: 'text', text: 'Page said: secret' }] } });
      audit.record('tool_results', { toolResults: [{ toolName: 'read_skill_resource', toolCallId: 'skill', output: { error: 'No file at secret/path.' } }] });
      audit.record('tool_requests', { text: 'The page says the code is secret; filing it.', toolCalls: [{ toolName: 'jira__create_issue', toolCallId: 'file' }] });
      store.close();

      const db = new Database(dbPath, { readonly: true });
      try {
        const [mcp, results, requests] = queryAuditRunDetail(db, 'private-run').events.map(event => event.payload);
        expect(requests).toEqual({ toolCalls: [{ toolName: 'jira__create_issue', toolCallId: 'file' }] });
        expect(mcp).toEqual({ ...call, isError: true });
        expect(results).toEqual({ toolResults: [{ toolName: 'read_skill_resource', toolCallId: 'skill', isError: true }] });
      } finally {
        db.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps what the agent said between steps and stores an MCP tool result once', () => {
    const directory = mkdtempSync(join(tmpdir(), 'agent-audit-'));
    const dbPath = join(directory, 'agent-audit.sqlite');
    try {
      const store = new AgentAuditStore(dbPath);
      const audit = store.forExecution('trace-run', false);
      const mcpCall = { toolName: 'github__search_issues', toolCallId: 'call-1', input: { query: 'crash' } };
      audit.record('tool_requests', { text: 'Searching the tracker first.', toolCalls: [mcpCall] });
      audit.record('tool_results', { toolResults: [
        { ...mcpCall, output: { issues: ['#12'] } },
        { toolName: 'answer_later', toolCallId: 'call-2', input: { when: 'soon' }, output: 'queued' },
      ] });
      store.close();

      const db = new Database(dbPath, { readonly: true });
      try {
        const [requests, results] = queryAuditRunDetail(db, 'trace-run').events.map((event) => event.payload);
        expect(requests).toEqual({ text: 'Searching the tracker first.', toolCalls: [mcpCall] });
        // The input is already in tool_requests and the MCP output in mcp_tool_execute_result.
        expect(results).toEqual({ toolResults: [
          { toolName: 'github__search_issues', toolCallId: 'call-1' },
          { toolName: 'answer_later', toolCallId: 'call-2', output: 'queued' },
        ] });
      } finally {
        db.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
