import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { render, screen, cleanup, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RuntimeShellSurface } from '../RuntimeShellSurface';
import type { RuntimePresentationSnapshot } from '../../types/ipc';

type Listener = (...args: unknown[]) => void;

const listeners: Record<string, Listener[]> = {};
const send = mock(() => {});
const invoke = mock(() => Promise.resolve());

function mockElectronAPI() {
  for (const key of Object.keys(listeners)) delete listeners[key];
  send.mockClear();
  invoke.mockClear();

  (window as unknown as { electronAPI: unknown }).electronAPI = {
    subscribe: (channel: string, callback: Listener) => {
      if (!listeners[channel]) listeners[channel] = [];
      listeners[channel].push(callback);
      return () => {
        listeners[channel] = (listeners[channel] ?? []).filter((l) => l !== callback);
      };
    },
    send,
    invoke,
  };
}

function emit(channel: string, ...args: unknown[]) {
  (listeners[channel] ?? []).forEach((l) => l(...args));
}

type SnapshotInput = DistributiveOmit<RuntimePresentationSnapshot, 'generation' | 'revision'> & { revision?: number };
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function showCard(snapshot: SnapshotInput) {
  act(() => {
    emit('runtime:snapshot', { generation: 1, revision: snapshot.revision ?? 1, ...snapshot });
  });
}

describe('RuntimeShellSurface agent cards', () => {
  afterEach(cleanup);

  // Approving must not hide which argument is which: two keys that humanize alike keep their exact names.
  it('keeps colliding argument names distinct and shows empty values', async () => {
    mockElectronAPI();
    render(<RuntimeShellSurface />);

    showCard({
      kind: 'agent-approval',
      agentRunId: 'run-1',
      approvalId: 'approval-args',
      serverId: 'mail',
      toolName: 'send_message',
      modelToolName: 'mail__send_message',
      arguments: { send_to: 'a@example.com', sendTo: 'b@example.com', note: '' },
      expiresAt: new Date(Date.now() + 30000).toISOString(),
    });

    expect(await screen.findByText('send_to')).toBeInTheDocument();
    expect(screen.getByText('sendTo')).toBeInTheDocument();
    expect(screen.getByText('Note')).toBeInTheDocument();
    expect(screen.getByText('(empty)')).toBeInTheDocument();
  });

  it('maps card shortcuts to decisions but leaves the denial note typeable', async () => {
    const user = userEvent.setup();
    mockElectronAPI();
    render(<RuntimeShellSurface />);

    showCard({
      kind: 'agent-approval',
      agentRunId: 'run-1',
      approvalId: 'approval-keys',
      serverId: 'mail',
      toolName: 'send_message',
      modelToolName: 'mail__send_message',
      arguments: { to: 'a@example.com' },
      expiresAt: new Date(Date.now() + 30000).toISOString(),
    });

    expect(await screen.findByText('Send message')).toBeInTheDocument();
    await user.type(await screen.findByLabelText('Optional denial message'), 'a{Enter}');
    expect(invoke).not.toHaveBeenCalled();

    screen.getByRole('alert').focus();
    await user.keyboard('a');

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(
      'agent:approval-decision',
      'run-1',
      'approval-keys',
      'always-allow',
      undefined,
    );
  });

  it('asks for a site once, with no Always allow to press or type', async () => {
    const user = userEvent.setup();
    mockElectronAPI();
    render(<RuntimeShellSurface />);

    showCard({
      kind: 'agent-approval',
      agentRunId: 'run-1',
      approvalId: 'approval-site',
      serverId: 'native-browser',
      toolName: 'browser_open',
      modelToolName: 'native-browser__browser_open',
      arguments: { url: 'https://github.com/login' },
      site: 'github.com',
      expiresAt: new Date(Date.now() + 30000).toISOString(),
    });

    expect(await screen.findByText('Allow the agent on github.com?')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /always allow/i })).toBeNull();
    screen.getByRole('alert').focus();
    await user.keyboard('a');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('sends populated denial feedback', async () => {
    const user = userEvent.setup();
    mockElectronAPI();
    render(<RuntimeShellSurface />);

    showCard({
      kind: 'agent-approval',
      agentRunId: 'run-1',
      approvalId: 'approval-feedback',
      serverId: 'mail',
      toolName: 'send_message',
      modelToolName: 'mail__send_message',
      arguments: { to: 'a@example.com' },
      expiresAt: new Date(Date.now() + 30000).toISOString(),
    });

    await user.type(
      await screen.findByLabelText('Optional denial message'),
      'Use the other account',
    );
    await user.click(await screen.findByRole('button', { name: 'Deny' }));

    expect(invoke).toHaveBeenCalledWith(
      'agent:approval-decision',
      'run-1',
      'approval-feedback',
      'denied',
      'Use the other account',
    );
  });

  it('allows approval decisions to be retried after IPC rejection', async () => {
    const user = userEvent.setup();
    mockElectronAPI();
    invoke.mockImplementationOnce(() => Promise.reject(new Error('sidecar unavailable')));
    render(<RuntimeShellSurface />);

    showCard({
      kind: 'agent-approval',
      agentRunId: 'run-1',
      approvalId: 'approval-retry',
      serverId: 'mail',
      toolName: 'send_message',
      modelToolName: 'mail__send_message',
      arguments: {},
      expiresAt: new Date(Date.now() + 30000).toISOString(),
    });

    await user.click(await screen.findByRole('button', { name: 'Deny' }));

    expect(await screen.findByRole('button', { name: 'Deny' })).toBeEnabled();
    expect(screen.queryByText('Sending…')).not.toBeInTheDocument();
  });

  it('keeps denial feedback drafts across preemption round-trips', async () => {
    const user = userEvent.setup();
    mockElectronAPI();
    render(<RuntimeShellSurface />);

    showCard({
      kind: 'agent-approval',
      agentRunId: 'run-1',
      approvalId: 'approval-draft',
      serverId: 'mail',
      toolName: 'send_message',
      modelToolName: 'mail__send_message',
      arguments: {},
      expiresAt: new Date(Date.now() + 30000).toISOString(),
    });

    const feedback = await screen.findByLabelText('Optional denial message');
    await user.type(feedback, 'Use the other account');

    // A dictation recording preempts the approval visually.
    showCard({
      kind: 'recording',
      recordingSessionId: 'session-1',
      intent: 'dictation',
      capabilities: { batch: true, streaming: false },
      durationWarningSeconds: null,
      captureStartedAt: null,
    });

    // The approval resurfaces after capture ends; the draft survives.
    showCard({
      kind: 'agent-approval',
      agentRunId: 'run-1',
      approvalId: 'approval-draft',
      serverId: 'mail',
      toolName: 'send_message',
      modelToolName: 'mail__send_message',
      arguments: {},
      expiresAt: new Date(Date.now() + 30000).toISOString(),
      revision: 5,
    });

    expect(await screen.findByLabelText('Optional denial message')).toHaveValue('Use the other account');
  });
});

describe('RuntimeShellSurface streaming preview', () => {
  afterEach(cleanup);

  it('keeps the recording timer anchored to capture start across preview revisions', () => {
    let now = 1_000_000;
    const ticks: Array<() => void> = [];
    const spies = [
      spyOn(Date, 'now').mockImplementation(() => now),
      spyOn(window, 'setInterval').mockImplementation(((callback: () => void) => {
        ticks.push(callback);
        return ticks.length;
      }) as typeof setInterval),
      spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0),
    ];
    const advance = (ms: number) => {
      now += ms;
      act(() => ticks.forEach((tick) => tick()));
    };
    try {
      mockElectronAPI();
      render(<RuntimeShellSurface />);
      const recording = {
        kind: 'recording',
        recordingSessionId: 'session-1',
        intent: 'dictation',
        capabilities: { batch: true, streaming: true },
        durationWarningSeconds: null,
      } as const;

      showCard({ ...recording, captureStartedAt: null });
      advance(1000);
      expect(screen.getByRole('status')).toHaveAttribute('aria-label', 'Preparing microphone');
      expect(screen.getByRole('status')).toHaveTextContent('Preparing mic…');
      expect(screen.getByRole('status')).not.toHaveTextContent(/\d\d:\d\d/);
      expect(ticks).toHaveLength(0);

      showCard({ ...recording, captureStartedAt: now, revision: 2 });
      expect(screen.getByRole('status')).toHaveTextContent('00:00');
      advance(3000);
      expect(screen.getByRole('status')).toHaveTextContent('00:03');

      // Each preview delta is a new revision of the same session; the clock keeps running.
      showCard({ ...recording, captureStartedAt: 1_001_000, committed: 'hello', revision: 3 });
      expect(screen.getByRole('status')).toHaveTextContent('00:03');
      advance(2000);
      showCard({ ...recording, captureStartedAt: 1_001_000, committed: 'hello there', revision: 4 });
      expect(screen.getByRole('status')).toHaveTextContent('00:05');
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });
});
