import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AuditHistorySettings } from '../AuditHistorySettings';
import { formatDuration, summarizeRunError } from '../audit-history-model';
import type { SettingsIpc } from '../settings-ipc';
import type { AuditEventDetail, AuditRunSummary, AuditTurn, AuditTurnTrace } from '../../../types/ipc';

afterEach(cleanup);

const unused = () => Promise.reject(new Error('unused'));

function auditIpc(overrides: Pick<SettingsIpc, 'getAuditRuns' | 'getAuditRunDetail'> & Partial<SettingsIpc>): SettingsIpc {
  return {
    onAuditRunUpdated: mock(() => undefined),
    listDictationHistory: mock(() => Promise.resolve({ entries: [], hasMore: false })),
    getDictationHistoryEntry: mock(() => Promise.resolve(null)),
    copyDictationHistoryEntry: mock(() => Promise.resolve()),
    deleteDictationHistoryEntry: mock(() => Promise.resolve()),
    clearDictationHistory: mock(() => Promise.resolve()),
    onDictationHistoryChanged: mock(() => undefined),
    listMicrophones: mock(() => Promise.resolve([])),
    getShortcutsPaused: mock(() => Promise.resolve(false)),
    setShortcutsPaused: mock((paused: boolean) => Promise.resolve(paused)),
    beginShortcutCapture: mock(() => Promise.resolve()),
    endShortcutCapture: mock(() => Promise.resolve()),
    previewCue: mock(() => Promise.resolve()),
    onShortcutsPausedChanged: mock(() => undefined),
    getConfig: mock(unused),
    setConfig: mock(() => Promise.resolve()),
    patchTranscriptionConfig: mock(unused),
    getAppInfo: mock(unused),
    getReleaseNotes: mock(() => Promise.resolve(null)),
    getUpdateStatus: mock(unused),
    checkForUpdates: mock(unused),
    testMcpServer: mock(() => Promise.resolve()),
    getMcpStatusSnapshot: mock(() => Promise.resolve({ revision: 0, servers: [] })),
    checkTranscriptionServer: mock(() => Promise.resolve(true)),
    checkTranscriptionReadiness: mock(() => Promise.resolve({ providerId: 'local-whisper-cpp', state: 'ready', message: 'ready', checkedAt: null })),
    onUpdateStatusChanged: mock(() => undefined),
    onNavigateRequested: mock(() => undefined),
    onMcpStatusSnapshot: mock(() => undefined),
    onTranscriptionReadinessChanged: mock(() => undefined),
    getDesktopStatus: mock(unused),
    setWaylandInsertion: mock(unused),
    onDesktopStatusChanged: mock(() => undefined),
    getManagedLocalModel: mock(unused),
    installManagedLocalModel: mock(unused),
    deleteManagedLocalModel: mock(unused),
    cancelManagedLocalModelInstall: mock(unused),
    onManagedLocalModelStateChanged: mock(() => undefined),
    onOnboardingCompleted: mock(() => undefined),
    onAgentConfigChanged: mock(() => () => {}),
    onCredentialChanged: mock(() => undefined),
    getCredentialStatus: mock(() => Promise.resolve({ available: true, exists: false })),
    saveCredential: mock(() => Promise.resolve({ available: true, exists: true })),
    removeCredential: mock(() => Promise.resolve({ available: true, exists: false })),
    validateAgentProvider: mock(() => Promise.resolve({ issues: [], credentials: 'available' as const })),
    testAgentProvider: mock(unused),
    cancelAgentProviderTest: mock(() => Promise.resolve()),
    onAgentProviderInvalidated: mock(() => undefined),
    getChatGptStatus: mock(() => Promise.resolve({ state: 'signed-out' as const })),
    signInChatGpt: mock(unused),
    signOutChatGpt: mock(() => Promise.resolve({ state: 'signed-out' as const })),
    listChatGptModels: mock(() => Promise.resolve([])),
    onChatGptChanged: mock(() => undefined),
    listSkills: mock(() => Promise.resolve([])),
    readSkill: mock(unused),
    saveSkill: mock(unused),
    selectSkillImport: mock(() => Promise.resolve(null)),
    importSkill: mock(unused),
    removeSkill: mock(unused),
    openSkillsFolder: mock(() => Promise.resolve()),
    getPluginCatalog: mock(unused),
    addPluginMarketplace: mock(unused),
    installPlugin: mock(unused),
    installPluginFolder: mock(unused),
    removePlugin: mock(unused),
    getMemory: mock(unused),
    editMemoryFact: mock(unused),
    removeMemoryFact: mock(unused),
    clearMemory: mock(unused),
    onMemoryChanged: mock(() => undefined),
    getComputerUseStatus: mock(unused),
    installComputerUse: mock(unused),
    cancelComputerUseInstall: mock(unused),
    uninstallComputerUse: mock(unused),
    onComputerUseStatusChanged: mock(() => undefined),
    getBrowserUseStatus: mock(unused),
    installBrowserUse: mock(unused),
    cancelBrowserUseInstall: mock(unused),
    uninstallBrowserUse: mock(unused),
    onBrowserUseStatusChanged: mock(() => undefined),
    ...overrides,
  };
}

const activeRun: AuditRunSummary = {
  agentRunId: 'run-1',
  startedAt: '2026-06-25T10:00:00.000Z',
  transcript: 'Active run',
  status: 'running',
  replies: 0,
  tools: [],
};
/** A turn the agent finished without calling a tool. */
const turn = (t: AuditTurn): AuditTurnTrace => ({ steps: [], approvals: 0, inputTokens: 0, outputTokens: 0, ...t });
const startedEvent: AuditEventDetail = {
  id: 1, agentRunId: 'run-1', eventType: 'run_started', payload: { transcript: 'Active run' }, createdAt: '2026-06-25T10:00:00.000Z',
};

describe('AuditHistorySettings run detail', () => {
  it('keeps the shown timeline when the user clicks the selected run again, and retries a failed one', async () => {
    let failDetail = true;
    const consoleErrorSpy = spyOn(console, 'error').mockImplementation(() => {});
    const settingsIpc = auditIpc({
      getAuditRuns: mock(() => Promise.resolve([activeRun])),
      getAuditRunDetail: mock(() => failDetail ? Promise.reject(new Error('offline')) : Promise.resolve({ turns: [turn({ transcript: 'Active run', startedAt: startedEvent.createdAt, status: 'running' })], events: [startedEvent] })),
    });

    try {
      render(<AuditHistorySettings settingsIpc={settingsIpc} />);
      expect(await screen.findByText("Couldn't load events for this run.")).toBeInTheDocument();

      failDetail = false;
      fireEvent.click(await screen.findByRole('option', { name: /Active run/ }));
      expect(await screen.findByText('Started')).toBeInTheDocument();
      expect(screen.queryByText("Couldn't load events for this run.")).toBeNull();
      expect(settingsIpc.getAuditRunDetail).toHaveBeenCalledTimes(2);

      fireEvent.click(screen.getByRole('option', { name: /Active run/ }));
      expect(screen.getByText('Started')).toBeInTheDocument();
      expect(screen.queryByText('Loading events…')).toBeNull();
      expect(settingsIpc.getAuditRunDetail).toHaveBeenCalledTimes(2);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('Refresh reloads the selected run, so a turn that finished meanwhile shows its answer', async () => {
    const finished: { answer?: string } = {};
    const settingsIpc = auditIpc({
      getAuditRuns: mock(() => Promise.resolve([activeRun])),
      getAuditRunDetail: mock(() => Promise.resolve({ events: [startedEvent], turns: [finished.answer
        ? turn({ transcript: 'Active run', startedAt: startedEvent.createdAt, status: 'completed', response: finished.answer })
        : turn({ transcript: 'Active run', startedAt: startedEvent.createdAt, status: 'running' })] })),
    });

    render(<AuditHistorySettings settingsIpc={settingsIpc} />);
    await screen.findByRole('option', { name: /Active run/ });
    await waitFor(() => expect(settingsIpc.getAuditRunDetail).toHaveBeenCalled());
    finished.answer = 'All done.';
    fireEvent.click(screen.getByRole('button', { name: 'Refresh agent history' }));
    expect(await screen.findByText('All done.')).toBeInTheDocument();
  });

  it('refreshes a running run when a new command ends it, though the update names only the new command', async () => {
    let notify: (runId: string) => void = () => undefined;
    const replaced: { yes?: boolean } = {};
    const current = () => turn({ transcript: 'Active run', startedAt: startedEvent.createdAt, status: replaced.yes ? 'interrupted' : 'running' });
    const settingsIpc = auditIpc({
      getAuditRuns: mock(() => Promise.resolve([{ ...activeRun, status: current().status }])),
      getAuditRunDetail: mock(() => Promise.resolve({ events: [startedEvent], turns: [current()] })),
      onAuditRunUpdated: mock((listener: (runId: string) => void) => { notify = listener; return () => undefined; }),
    });

    render(<AuditHistorySettings settingsIpc={settingsIpc} />);
    const heading = await screen.findByRole('heading', { name: 'Active run' });
    await waitFor(() => expect(heading.parentElement).toHaveTextContent('Running'));
    replaced.yes = true;
    notify('new-command');
    await waitFor(() => expect(heading.parentElement).toHaveTextContent('Interrupted'), { timeout: 2000 });
  });

  it('shows every reply with its own ending, and says when an older version left an answer out', async () => {
    const at = '2026-06-25T10:00:00.000Z';
    const settingsIpc = auditIpc({
      getAuditRuns: mock(() => Promise.resolve([{ ...activeRun, transcript: 'Plan a trip', status: 'failed' as const, replies: 2 }])),
      getAuditRunDetail: mock(() => Promise.resolve({ events: [], turns: [
        { ...turn({ transcript: 'Plan a trip', startedAt: at, status: 'completed', response: 'Here is the plan.' }), approvals: 1, steps: [
          { text: 'Checking flights first.', calls: [{ label: 'Search flights', detail: 'Delhi to Goa', state: 'done', approved: true, durationMs: 1200 }] },
          { calls: [{ label: 'Open page', detail: 'bank.example', state: 'denied' }] },
        ] },
        turn({ transcript: 'Check in a browser', startedAt: at, status: 'completed' }),
        turn({ transcript: 'Book it', startedAt: at, status: 'failed', error: 'Payment needed. | HTTP 402' }),
      ] })),
    });

    render(<AuditHistorySettings settingsIpc={settingsIpc} />);
    const row = await screen.findByRole('option', { name: /Plan a trip/ });
    expect(row).toHaveTextContent('2 replies');
    expect(row).toHaveTextContent('Failed');
    expect(await screen.findByText('Here is the plan.')).toBeInTheDocument();
    // The path the first command took: what the agent said, each tool call and how it ended.
    expect(screen.getByText('Checking flights first.')).toBeInTheDocument();
    expect(screen.getByText('Search flights').parentElement?.parentElement).toHaveTextContent('Approved · 1.2 s');
    expect(screen.getByText('Open page').parentElement?.parentElement).toHaveTextContent('Denied');
    expect(screen.getByText('Check in a browser')).toBeInTheDocument();
    expect(screen.getByText(/Answer not saved/)).toBeInTheDocument();
    expect(screen.getByText('Book it')).toBeInTheDocument();
    expect(screen.getByText('Payment needed.')).toBeInTheDocument();
    // The failed reply has its badge; the first command's own status is completed, so the heading has none.
    expect(screen.getByRole('heading', { name: 'Plan a trip' }).parentElement).not.toHaveTextContent('Failed');
    expect(screen.getByText('Book it').parentElement).toHaveTextContent('Failed');
  });
});

describe('audit history model', () => {
  it('rounds a duration before choosing its unit', () => {
    expect([999.6, 1200, 9960, 59_600, 61_000].map(formatDuration)).toEqual(['1.0 s', '1.2 s', '10 s', '1 min 0 s', '1 min 1 s']);
  });

  it('leads provider errors with their human message', () => {
    expect(summarizeRunError('Upstream request failed: payment needed. | HTTP 403 | Response: {}')).toBe('Upstream request failed: payment needed.');
    expect(summarizeRunError('Plain failure')).toBe('Plain failure');
  });
});
