import { beforeEach, describe, expect, it, mock } from 'bun:test';

const vi = { fn: mock };
const mergeDiscoveredTools = vi.fn();
const getConfig = vi.fn(() => ({
  agent: {
    mcpServers: [
      { id: 'mail', displayName: 'Gmail' },
    ],
  },
}));

const harness = {
  presenter: {
    beginRun: vi.fn(),
    status: vi.fn(),
    streaming: vi.fn(),
    approval: vi.fn(),
    completed: vi.fn(),
    memoryNote: vi.fn(),
    failed: vi.fn(),
    cancelled: vi.fn(),
  },
};

describe('SidecarEventRouter', () => {
  let send: ReturnType<typeof vi.fn>;
  let getSettingsWindow: ReturnType<typeof vi.fn>;
  let getActiveAgentRunId: ReturnType<typeof vi.fn>;
  let openExternal: ReturnType<typeof vi.fn>;
  let recordMcpStatus: ReturnType<typeof vi.fn>;
  let router: import('../sidecar-event-router').SidecarEventRouter;

  beforeEach(async () => {
    const { createSidecarEventRouter } = await import(`../sidecar-event-router?test=${Date.now()}-${Math.random()}`);
    send = vi.fn();
    getSettingsWindow = vi.fn(() => ({
      webContents: { send },
      isDestroyed: vi.fn(() => false),
    }));
    getActiveAgentRunId = vi.fn(() => 'run-1');
    openExternal = vi.fn(async () => undefined);
    recordMcpStatus = vi.fn(() => ({
      revision: 7,
      servers: [{ serverId: 'mail', status: 'connected', message: 'ready' }],
    }));
    mergeDiscoveredTools.mockClear();
    for (const fn of Object.values(harness.presenter)) fn.mockClear();
    router = createSidecarEventRouter({
      getSettingsWindow,
      getActiveAgentRunId,
      presenter: harness.presenter,
      openExternal,
      mergeDiscoveredTools,
      getConfig,
      recordMcpStatus,
    });
  });

  it('presents one approval card per request without redundant waiting status', () => {
    router.handle({
      type: 'approval:requested',
      agentRunId: 'run-1',
      approvalId: 'approval-1',
      serverId: 'mail',
      toolName: 'send_email',
      modelToolName: 'mail__send_email',
      arguments: { to: 'a@example.com' },
      expiresAt: '2026-05-11T12:00:00.000Z',
    });

    // The approval card is the waiting presentation; no separate status is needed.
    expect(harness.presenter.approval).toHaveBeenCalledTimes(1);
    expect(harness.presenter.approval).toHaveBeenCalledWith({
      agentRunId: 'run-1',
      approvalId: 'approval-1',
      serverId: 'mail',
      serverDisplayName: 'Gmail',
      toolName: 'send_email',
      modelToolName: 'mail__send_email',
      arguments: { to: 'a@example.com' },
      expiresAt: '2026-05-11T12:00:00.000Z',
    });
    expect(harness.presenter.status).not.toHaveBeenCalled();
  });

  it('drops stale run events before they reach the presenter', () => {
    getActiveAgentRunId.mockReturnValue('run-current');

    router.handle({ type: 'agent:status', agentRunId: 'run-stale', status: 'Late news' });
    router.handle({ type: 'agent:steps', agentRunId: 'run-stale', steps: [{ text: 'x', tools: [] }] });
    router.handle({ type: 'approval:requested', agentRunId: 'run-stale', approvalId: 'a', serverId: 's', toolName: 't', modelToolName: 's__t', arguments: {}, expiresAt: '2026-05-11T12:00:00.000Z' });

    expect(harness.presenter.status).not.toHaveBeenCalled();
    expect(harness.presenter.streaming).not.toHaveBeenCalled();
    expect(harness.presenter.approval).not.toHaveBeenCalled();
  });

  it('tells History a run ended after main moved on, without touching the card', () => {
    // Cancelled by a new recording that never became a command, so nothing else refreshes History.
    getActiveAgentRunId.mockReturnValue(null);

    router.handle({ type: 'agent:cancelled', agentRunId: 'run-stale' });

    expect(send).toHaveBeenCalledWith('audit:run-updated', 'run-stale');
    expect(harness.presenter.cancelled).not.toHaveBeenCalled();
  });
});
