import { describe, expect, it } from 'bun:test';
import { traceRun } from '../audit-trace';
import type { AuditSummaryEventRow } from '../audit-summary';

const NOW = Date.parse('2026-06-25T12:00:00.000Z');

/** Rows a second apart, in the order the sidecar writes them. */
function rows(events: Array<[eventType: string, payload?: Record<string, unknown>]>) {
  return events.map(([eventType, payload = {}], index): AuditSummaryEventRow => ({
    id: index + 1,
    agent_run_id: 'run',
    event_type: eventType,
    payload_json: JSON.stringify(payload),
    created_at: new Date(Date.parse('2026-06-25T10:00:00.000Z') + index * 1000).toISOString(),
  }));
}

describe('traceRun', () => {
  it('shows each step as what the model said, then its tool calls and how each ended', () => {
    const [turn] = traceRun(rows([
      ['run_started', { transcript: 'Plan a trip and save it' }],
      ['provider_usage', { inputTokens: 2000, outputTokens: 100 }],
      ['mcp_tool_execute_started', { serverId: 'exa', toolName: 'web_search', toolCallId: 'search' }],
      ['mcp_tool_execute_result', { serverId: 'exa', toolName: 'web_search', toolCallId: 'search', durationMs: 600 }],
      ['tool_requests', { text: 'Searching first.', toolCalls: [
        { toolName: 'tool_search', toolCallId: 'find', input: { query: 'notion' } },
        { toolName: 'exa__web_search', toolCallId: 'search', input: { objective: 'trip', query: 'Dharamshala   in April' } },
      ] }],
      ['tool_results', { toolResults: [{ toolCallId: 'find', toolName: 'tool_search', output: {} }, { toolCallId: 'search', toolName: 'exa__web_search' }] }],
      ['provider_usage', { inputTokens: 3000, outputTokens: 200 }],
      ['tool_requests', { toolCalls: [
        { toolName: 'notion__create_page', toolCallId: 'save', input: { title: 'Trip' } },
        { toolName: 'notion__delete_page', toolCallId: 'delete', input: { id: 'old' } },
        { toolName: 'native-browser__browser_open', toolCallId: 'open' },
        { toolName: 'native-browser__browser_read_page', toolCallId: 'read' },
      ] }],
      ['browser_use_tool_execute', { toolName: 'browser_read_page', toolCallId: 'read', site: 'news.example', ok: true, approved: true, durationMs: 40 }],
      ['approval_decision', { serverId: 'native-browser', site: 'example.com', toolCallId: 'open', approved: false, answered: true }],
      ['browser_use_tool_execute', { toolName: 'browser_open', toolCallId: 'open', site: 'example.com', ok: false, errorCode: 'SITE_NOT_ALLOWED', durationMs: 10 }],
      ['tool_approval_requests', { approvalRequests: [
        { approvalId: 'a1', toolCall: { toolCallId: 'save', toolName: 'notion__create_page' } },
        { approvalId: 'a2', toolCall: { toolCallId: 'delete', toolName: 'notion__delete_page' } },
      ] }],
      ['approval_decision', { serverId: 'notion', toolCallId: 'save', approved: true, answered: true }],
      ['approval_decision', { serverId: 'notion', toolCallId: 'delete', approved: false, answered: true }],
      ['tool_approval_responses_sent', { approvalResponses: [{ approvalId: 'a1', approved: true }, { approvalId: 'a2', approved: false }] }],
      ['approval_decision', { serverId: 'native-browser', site: 'news.example', approved: true }],
      ['mcp_tool_execute_error', { serverId: 'notion', toolName: 'create_page', toolCallId: 'save', durationMs: 500, error: { name: 'Error', message: 'Block limit reached | HTTP 402' } }],
      ['run_completed', { response: 'Could not save.' }],
    ]), NOW);

    expect(turn).toMatchObject({
      status: 'completed', response: 'Could not save.', approvals: 2, inputTokens: 5000, outputTokens: 300, durationMs: 17_000,
      steps: [
        { text: 'Searching first.', calls: [
          { label: 'Tool search', detail: 'notion', state: 'done' },
          { label: 'Web search', detail: 'Dharamshala in April', state: 'done', durationMs: 600 },
        ] },
        { calls: [
          { label: 'Create page', detail: 'Trip', state: 'failed', approved: true, error: 'Block limit reached', durationMs: 500 },
          { label: 'Delete page', detail: 'old', state: 'denied' },
          { label: 'Browser open', detail: 'example.com', state: 'denied', error: 'Site not allowed', durationMs: 10 },
          { label: 'Browser read page', detail: 'news.example', state: 'done', approved: true, durationMs: 40 },
        ] },
      ],
    });
    expect(turn?.steps[1]?.calls[1]?.approved).toBeUndefined();
  });

  it('keeps each reply\'s path in its own turn, and a running turn has no duration', () => {
    const turns = traceRun(rows([
      ['run_started', { transcript: 'Weather?' }],
      ['tool_requests', { toolCalls: [{ toolName: 'weather__now', toolCallId: 'one' }] }],
      ['run_completed', { response: 'Which city?' }],
      ['run_started', { transcript: 'Pune.' }],
      ['tool_requests', { toolCalls: [{ toolName: 'weather__now', toolCallId: 'two' }] }],
    ]), Date.parse('2026-06-25T10:00:10.000Z'));

    expect(turns.map(turn => turn.steps.length)).toEqual([1, 1]);
    expect(turns[0]?.durationMs).toBe(2000);
    expect(turns[1]).toMatchObject({ status: 'running', steps: [{ calls: [{ label: 'Now' }] }] });
    expect(turns[1]?.durationMs).toBeUndefined();
    expect(turns[1]?.steps[0]?.calls[0]?.state).toBeUndefined();
  });

  it('shows a server\'s own error result as failed, kept or not, and the calls of a step the user stopped', () => {
    const [turn] = traceRun(rows([
      ['run_started', { transcript: 'File it' }],
      ['mcp_tool_execute_result', { serverId: 'jira', toolName: 'create_issue', toolCallId: 'file', durationMs: 90,
        result: { isError: true, content: [{ type: 'text', text: 'Project KEY not found.\nDetails: 404' }] } }],
      // After Browser Use or Computer Use only how a call ended is kept.
      ['mcp_tool_execute_result', { serverId: 'jira', toolName: 'link_issue', toolCallId: 'link', durationMs: 30, isError: true }],
      ['tool_requests', { toolCalls: [{ toolName: 'jira__create_issue', toolCallId: 'file' }, { toolName: 'jira__link_issue', toolCallId: 'link' }] }],
      // The next step's tools ran, but the user cancelled before the step ended.
      ['mcp_tool_execute_started', { serverId: 'jira', toolName: 'update_issue', toolCallId: 'update', arguments: { id: 'KEY-1' } }],
      ['mcp_tool_execute_result', { serverId: 'jira', toolName: 'update_issue', toolCallId: 'update', durationMs: 70 }],
      ['mcp_tool_execute_started', { serverId: 'jira', toolName: 'assign_issue', toolCallId: 'assign' }],
      ['run_interrupted', { transcript: 'File it' }],
    ]), NOW);

    expect(turn?.steps).toEqual([
      { calls: [
        { label: 'Create issue', state: 'failed', error: 'Project KEY not found.', durationMs: 90 },
        { label: 'Link issue', state: 'failed', error: 'The tool reported an error.', durationMs: 30 },
      ] },
      { calls: [{ label: 'Update issue', detail: 'KEY-1', state: 'done', durationMs: 70 }, { label: 'Assign issue' }] },
    ]);
  });

  it('reads a failure a tool returned instead of throwing, and keeps an approval made before the user cancelled', () => {
    const [turn] = traceRun(rows([
      ['run_started', { transcript: 'Use the skill and file it' }],
      ['tool_requests', { toolCalls: [
        { toolName: 'read_skill_resource', toolCallId: 'skill' },
        { toolName: 'jira__search', toolCallId: 'find' },
        { toolName: 'jira__create_issue', toolCallId: 'file' },
        { toolName: 'jira__link_issue', toolCallId: 'link' },
        { toolName: 'jira__tag_issue', toolCallId: 'tag' },
        { toolName: 'read_skill_resource', toolCallId: 'private-skill' },
        { toolName: 'read_skill_resource', toolCallId: 'private-ok' },
        { toolName: 'read_skill_resource', toolCallId: 'older-private' },
        { toolName: 'read_skill_resource', toolCallId: 'no-path', invalid: true },
      ] }],
      ['tool_results', { toolResults: [
        { toolName: 'read_skill_resource', toolCallId: 'skill', output: { error: 'Load the skill instructions first.' } },
        // After Browser Use or Computer Use only the failure is kept.
        { toolName: 'read_skill_resource', toolCallId: 'private-skill', isError: true },
        { toolName: 'read_skill_resource', toolCallId: 'private-ok', isError: false },
        // Older versions kept neither the output nor whether it failed: no outcome rather than a guess.
        { toolName: 'read_skill_resource', toolCallId: 'older-private' },
        // Older rows kept an MCP tool's output here.
        { toolName: 'jira__search', toolCallId: 'find', output: { isError: true, content: [{ type: 'text', text: 'Bad JQL.' }] } },
      ] }],
      ['tool_approval_requests', { approvalRequests: [
        { approvalId: 'a1', toolCall: { toolCallId: 'file' } }, { approvalId: 'a2', toolCall: { toolCallId: 'link' } },
        { approvalId: 'a3', toolCall: { toolCallId: 'tag' } },
      ] }],
      ['approval_decision', { serverId: 'jira', toolCallId: 'file', approved: true, answered: true }],
      ['approval_decision', { serverId: 'jira', toolCallId: 'link', approved: false, answered: true, message: 'Not that one.' }],
      // Cancelled while the third card was up: its prompt closes unanswered, and no batch response is written.
      ['run_interrupted', { transcript: 'Use the skill and file it' }],
      ['approval_decision', { serverId: 'jira', toolCallId: 'tag', approved: false, message: 'Agent run was interrupted.' }],
    ]), NOW);

    expect(turn).toMatchObject({ approvals: 1, steps: [{ calls: [
      { label: 'Read skill resource', state: 'failed', error: 'Load the skill instructions first.' },
      { label: 'Search', state: 'failed', error: 'Bad JQL.' },
      { label: 'Create issue', approved: true },
      { label: 'Link issue', state: 'denied' },
      { label: 'Tag issue' },
      { label: 'Read skill resource', state: 'failed', error: 'The tool reported an error.' },
      { label: 'Read skill resource', state: 'done' },
      { label: 'Read skill resource' },
      { label: 'Read skill resource', state: 'failed', error: 'The agent called it with input it does not accept.' },
    ] }] });
    expect(turn?.steps[0]?.calls[7]).toEqual({ label: 'Read skill resource' });
    expect(turn?.steps[0]?.calls[4]).toEqual({ label: 'Tag issue' });
  });

  it('older rows without call ids still show the calls, with what their results say', () => {
    const [turn] = traceRun(rows([
      ['run_started', { transcript: 'Check the site' }],
      ['tool_requests', { toolCalls: [{ toolName: 'native-browser__browser_open', toolCallId: 'open' }, { toolName: 'exa__web_search', toolCallId: 'search', input: { query: 'q' } }] }],
      ['browser_use_tool_execute', { toolName: 'browser_open', site: 'example.com', ok: true }],
      ['tool_results', { toolResults: [{ toolCallId: 'open', toolName: 'native-browser__browser_open' }, { toolCallId: 'search', toolName: 'exa__web_search', output: {} }] }],
      ['run_completed', {}],
    ]), NOW);

    expect(turn?.steps[0]?.calls).toEqual([{ label: 'Browser open' }, { label: 'Web search', detail: 'q', state: 'done' }]);
  });

  it('shows what ran in a step the user stopped, and an expired site approval as failed', () => {
    const [turn] = traceRun(rows([
      ['run_started', { transcript: 'Use the skill, then check the site' }],
      ['skill_resource_read', { name: 'crm', modelToolName: 'shuddhalekhan_read_skill_resource', toolCallId: 'skill' }],
      // Nobody answered the site card before the tool timed out.
      ['approval_decision', { serverId: 'native-browser', site: 'example.com', toolCallId: 'open', approved: false, answered: false }],
      ['browser_use_tool_execute', { toolName: 'browser_open', toolCallId: 'open', site: 'example.com', ok: false, errorCode: 'SITE_NOT_ALLOWED' }],
      ['run_interrupted', { transcript: 'Use the skill, then check the site' }],
    ]), NOW);

    expect(turn?.steps).toEqual([{ calls: [
      { label: 'Shuddhalekhan read skill resource', detail: 'crm', state: 'done' },
      { label: 'Browser open', detail: 'example.com', state: 'failed', error: 'Site not allowed' },
    ] }]);
  });

  it('shows an expired approval as not denied, a failed skill and a taken-over call in a stopped step, and no guesses from older rows', () => {
    const [turn] = traceRun(rows([
      ['run_started', { transcript: 'Search twice, then check the site' }],
      // Older rows name the tool but not the call, so they are not matched to calls (Raw events lists them).
      ['mcp_tool_execute_started', { serverId: 'exa', toolName: 'web_search', arguments: { query: 'pune' } }],
      ['tool_requests', { toolCalls: [{ toolName: 'exa__web_search', input: { query: 'pune' } }, { toolName: 'notion__create_page', toolCallId: 'save' },
        { toolName: 'exa__web_search', toolCallId: 'bad', input: { query: 'mumbai' }, invalid: true }] }],
      ['tool_approval_requests', { approvalRequests: [{ approvalId: 'a1', toolCall: { toolCallId: 'save' } }] }],
      // Nobody answered; the SDK still hears a no.
      ['approval_decision', { serverId: 'notion', toolCallId: 'save', approved: false, message: 'Tool approval expired.' }],
      ['tool_approval_responses_sent', { approvalResponses: [{ approvalId: 'a1', approved: false }] }],
      ['mcp_tool_execute_started', { serverId: 'exa', toolName: 'web_search', arguments: { query: 'mumbai' } }],
      ['browser_use_tool_execute', { toolName: 'browser_read_page', site: 'old.example', ok: true }],
      ['skill_resource_read', { name: 'crm', modelToolName: 'shuddhalekhan_read_skill_resource', toolCallId: 'skill', isError: true, error: { message: 'No such file.' } }],
      // The user took over the browser before this call finished.
      ['status', { status: 'Using Browser open', tool: 'native-browser.browser_open', toolCallId: 'open' }],
      ['run_completed', { response: 'You took over.' }],
    ]), NOW);

    expect(turn?.steps).toEqual([
      { calls: [{ label: 'Web search', detail: 'pune' }, { label: 'Create page' },
        { label: 'Web search', detail: 'mumbai', state: 'failed', error: 'The agent called it with input it does not accept.' }] },
      { calls: [
        { label: 'Shuddhalekhan read skill resource', detail: 'crm', state: 'failed', error: 'No such file.' },
        { label: 'Browser open' },
      ] },
    ]);
  });

  it('shows no outcome rather than another call\'s when a provider repeats a call id', () => {
    const [turn] = traceRun(rows([
      ['run_started', { transcript: 'Search' }],
      ['mcp_tool_execute_error', { serverId: 'exa', toolName: 'web_search', toolCallId: 'search:0', error: { message: 'Rate limited' } }],
      ['tool_requests', { toolCalls: [{ toolName: 'exa__web_search', toolCallId: 'search:0', input: { query: 'pune' } }] }],
      ['mcp_tool_execute_result', { serverId: 'exa', toolName: 'web_search', toolCallId: 'search:0', durationMs: 50 }],
      ['tool_requests', { toolCalls: [{ toolName: 'exa__web_search', toolCallId: 'search:0', input: { query: 'pune' } }] }],
      ['run_completed', { response: 'Found it.' }],
    ]), NOW);

    expect(turn?.steps).toEqual([
      { calls: [{ label: 'Web search', detail: 'pune' }] },
      { calls: [{ label: 'Web search', detail: 'pune' }] },
    ]);
  });

  it('shows no outcome when a reused call id runs again in a step the user stopped', () => {
    const [turn] = traceRun(rows([
      ['run_started', { transcript: 'Search' }],
      ['mcp_tool_execute_result', { serverId: 'exa', toolName: 'web_search', toolCallId: 'search:0', durationMs: 50 }],
      ['tool_requests', { toolCalls: [{ toolName: 'exa__web_search', toolCallId: 'search:0', input: { query: 'pune' } }] }],
      ['mcp_tool_execute_error', { serverId: 'exa', toolName: 'web_search', modelToolName: 'exa__web_search', toolCallId: 'search:0', error: { message: 'Rate limited' } }],
      ['run_interrupted', { reason: 'Stopped.' }],
    ]), NOW);

    expect(turn?.steps).toEqual([
      { calls: [{ label: 'Web search', detail: 'pune' }] },
      { calls: [{ label: 'Web search' }] },
    ]);
  });

  it('times a turn to the ending it kept, not a duplicate interruption older versions wrote after it', () => {
    const [turn] = traceRun(rows([
      ['run_started', { transcript: 'Search' }],
      ['run_interrupted', { reason: 'Stopped.' }],
      ['run_interrupted', { reason: 'Agent Mode stopped before the run finished.' }],
    ]), NOW);
    expect(turn).toMatchObject({ status: 'interrupted', durationMs: 1000 });
  });
});
