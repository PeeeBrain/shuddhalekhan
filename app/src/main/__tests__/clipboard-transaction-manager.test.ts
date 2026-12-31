import { describe, expect, it, mock, beforeEach } from 'bun:test';
import {
  ClipboardTransactionManager,
  type ClipboardIO,
  type ForegroundInspector,
  type InputSimulator,
  type ClipboardMonitor,
  type PasteStrategyResolver,
  type ClipboardSnapshot,
  type TransientWrite,
} from '../clipboard-transaction-manager';
import type { DictationTargetSnapshot } from '../../types/ipc';

const defaultTarget: DictationTargetSnapshot = {
  kind: 'win32',
  hwnd: 12345,
  processId: 67890,
  processCreationTime: '2026-01-01T00:00:00.000Z',
  threadId: 111,
  windowClass: 'Notepad',
  executablePath: 'C:\\Windows\\notepad.exe',
  capturedAt: new Date().toISOString(),
};

function createClipboardSnapshot(overrides: Partial<ClipboardSnapshot> = {}): ClipboardSnapshot {
  return { wasEmpty: false, text: 'original clipboard', skippedFormats: [], ...overrides };
}

describe('ClipboardTransactionManager', () => {
  let mockClipboardIO: ClipboardIO;
  let mockForegroundInspector: { captureTarget: ForegroundInspector };
  let mockInputSimulator: { simulatePaste: InputSimulator };
  let mockClipboardMonitor: { getSequenceNumber: ClipboardMonitor };
  let mockPasteStrategyResolver: { resolveStrategy: PasteStrategyResolver };
  let mockDelay: ReturnType<typeof mock>;

  beforeEach(() => {
    mockClipboardIO = {
      captureSnapshot: mock(() => createClipboardSnapshot()),
      restoreSnapshot: mock(() => undefined),
      writeText: mock(() => undefined),
      writeTransientText: mock((): TransientWrite => 'staged'),
    };

    mockForegroundInspector = {
      captureTarget: mock(() => defaultTarget),
    };

    mockInputSimulator = {
      simulatePaste: mock(() => ({ acceptedEvents: 4 })),
    };

    mockClipboardMonitor = {
      getSequenceNumber: mock(() => 1),
    };

    mockPasteStrategyResolver = {
      resolveStrategy: mock(() => 'ctrl-v'),
    };

    mockDelay = mock(async () => undefined);
  });

  function createManager() {
    return new ClipboardTransactionManager(
      mockClipboardIO,
      () => mockForegroundInspector.captureTarget(),
      strategy => mockInputSimulator.simulatePaste(strategy),
      () => mockClipboardMonitor.getSequenceNumber(),
      executable => mockPasteStrategyResolver.resolveStrategy(executable),
      {
        delayFn: mockDelay,
      }
    );
  }

  /** A clipboard whose every write bumps the sequence, with restore timers the test fires by hand. */
  function fakeClipboard() {
    const state = { sequence: 1, clipboard: 'original', writes: [] as string[], restoreTimers: [] as (() => void)[] };
    const write = (text = '') => {
      state.sequence += 1;
      state.clipboard = text;
      state.writes.push(text);
    };
    mockClipboardMonitor.getSequenceNumber = mock(() => state.sequence);
    mockClipboardIO.captureSnapshot = mock(() => createClipboardSnapshot({ text: state.clipboard }));
    mockClipboardIO.writeTransientText = mock((text: string): TransientWrite => {
      write(text);
      return 'staged';
    });
    mockClipboardIO.writeText = mock(write);
    mockClipboardIO.restoreSnapshot = mock((snapshot: ClipboardSnapshot) => write(snapshot.text));
    mockDelay = mock((ms: number) => ms === 500
      ? new Promise<void>((resolve) => state.restoreTimers.push(resolve))
      : Promise.resolve());
    return state;
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('keeps the original clipboard across rapid Dictations instead of restoring it while a target may still read', async () => {
    const fake = fakeClipboard();
    const manager = createManager();

    expect((await manager.inject('first')).kind).toBe('input-dispatched');
    expect((await manager.inject('second')).kind).toBe('input-dispatched');
    // The second paste took over the waiting restore: the first transcript stayed until the second replaced it.
    expect(fake.writes).toEqual(['first', 'second']);
    expect(mockClipboardIO.captureSnapshot).toHaveBeenCalledTimes(1);

    fake.restoreTimers[0]();
    await settle();
    expect(fake.writes).toEqual(['first', 'second']);

    fake.restoreTimers[1]();
    await settle();
    expect(fake.writes).toEqual(['first', 'second', 'original']);
  });

  it('puts the original clipboard back at once when the next Dictation is cancelled before its paste', async () => {
    const fake = fakeClipboard();
    const controller = new AbortController();
    const delay = mockDelay;
    let settles = 0;
    // The user cancels while the second transcript settles on the clipboard.
    mockDelay = mock((ms: number) => {
      if (ms === 50 && ++settles === 2) controller.abort();
      return delay(ms);
    });
    const manager = createManager();
    expect((await manager.inject('first')).kind).toBe('input-dispatched');

    expect(await manager.inject('second', { signal: controller.signal })).toMatchObject({ kind: 'input-blocked' });

    expect(mockInputSimulator.simulatePaste).toHaveBeenCalledTimes(1);
    expect(fake.clipboard).toBe('original');
  });

  it('snapshots a copy made between Dictations as the clipboard to restore', async () => {
    const fake = fakeClipboard();
    const manager = createManager();

    expect((await manager.inject('first')).kind).toBe('input-dispatched');
    await manager.stage('the user copy');
    expect((await manager.inject('second')).kind).toBe('input-dispatched');
    await manager.flushRestore();

    expect(fake.clipboard).toBe('the user copy');
  });

  it('leaves a copy made after the paste in place', async () => {
    let sequence = 1;
    mockClipboardMonitor.getSequenceNumber = mock(() => sequence);
    mockDelay = mock((ms: number) => ms === 500 ? new Promise<void>(() => undefined) : Promise.resolve());
    const manager = createManager();

    expect(await manager.inject('hello')).toEqual({ kind: 'input-dispatched', acceptedEvents: 4 });
    sequence += 1; // the user copies something
    await manager.flushRestore();

    expect(mockClipboardIO.restoreSnapshot).not.toHaveBeenCalled();
  });

  it('cancels during clipboard staging without dispatching input and restores the original clipboard', async () => {
    const controller = new AbortController();
    mockDelay = mock(async () => { controller.abort(); });
    const result = await createManager().inject('cancelled text', { target: defaultTarget, signal: controller.signal });
    expect(result).toMatchObject({ kind: 'input-blocked', acceptedEvents: 0 });
    expect(mockInputSimulator.simulatePaste).not.toHaveBeenCalled();
    expect(mockClipboardIO.restoreSnapshot).toHaveBeenCalledWith(createClipboardSnapshot(), 1);
  });

  it('blocks paste when the original process ID is reused by a new process', async () => {
    mockForegroundInspector.captureTarget = mock(() => ({
      ...defaultTarget, processCreationTime: '2026-01-01T00:00:01.000Z',
    }));

    const result = await createManager().inject('private transcript', { target: defaultTarget });

    expect(result.kind).toBe('target-changed');
    expect(mockInputSimulator.simulatePaste).not.toHaveBeenCalled();
    expect(mockClipboardIO.writeTransientText).not.toHaveBeenCalled();
  });

  it('blocks injection into another window within the same process', async () => {
    mockForegroundInspector.captureTarget = mock(() => ({
      ...defaultTarget,
      hwnd: 54321, // Different window
    }));
    const manager = createManager();

    const result = await manager.inject('hello', { target: defaultTarget });

    expect(result.kind).toBe('target-changed');
    expect(mockInputSimulator.simulatePaste).not.toHaveBeenCalled();
  });

  for (const target of [defaultTarget, null]) {
    it(`blocks a process switch during staging for ${target ? 'recorded' : 'manual'} paste`, async () => {
      let foreground = defaultTarget;
      mockForegroundInspector.captureTarget = mock(() => foreground);
      mockDelay = mock(async () => {
        foreground = { ...defaultTarget, processId: 99999 };
      });

      const result = await createManager().inject('hello', { target });

      expect(result.kind).toBe('target-changed');
      expect(mockInputSimulator.simulatePaste).not.toHaveBeenCalled();
      expect(mockClipboardIO.restoreSnapshot).toHaveBeenCalledWith(createClipboardSnapshot(), 1);
    });
  }

  it('blocks dispatch when foreground inspection fails after staging', async () => {
    let stagingFinished = false;
    mockDelay = mock(async () => { stagingFinished = true; });
    mockForegroundInspector.captureTarget = mock(() => {
      if (stagingFinished) throw new Error('foreground unavailable');
      return defaultTarget;
    });

    const result = await createManager().inject('hello', { target: defaultTarget });

    expect(result.kind).toBe('target-changed');
    expect(mockInputSimulator.simulatePaste).not.toHaveBeenCalled();
    expect(mockClipboardIO.restoreSnapshot).toHaveBeenCalledWith(createClipboardSnapshot(), 1);
  });

  it('restores the original clipboard when staging fails after clearing it', async () => {
    mockClipboardIO.writeTransientText = mock((): TransientWrite => 'cleared');

    const result = await createManager().inject('private transcript');

    expect(result).toEqual({ kind: 'error', message: 'Clipboard transaction failed: the transcript could not be staged' });
    expect(mockInputSimulator.simulatePaste).not.toHaveBeenCalled();
    expect(mockClipboardIO.restoreSnapshot).toHaveBeenCalledWith(createClipboardSnapshot(), 1);
  });

  it('offers Retry and leaves a newer copy alone when staging fails without touching the clipboard', async () => {
    let sequence = 1;
    mockClipboardMonitor.getSequenceNumber = mock(() => sequence);
    // Another app copies while it holds the clipboard, so the native write gives up untouched.
    mockClipboardIO.writeTransientText = mock((): TransientWrite => {
      sequence += 1;
      throw new Error('OpenClipboard failed (Win32 error 5)');
    });

    const result = await createManager().inject('private transcript');

    expect(result).toEqual({ kind: 'input-blocked', acceptedEvents: 0,
      reason: 'Clipboard transaction failed: OpenClipboard failed (Win32 error 5)' });
    expect(mockClipboardIO.restoreSnapshot).not.toHaveBeenCalled();
  });

  it('offers Retry when another app holds the clipboard while it is being read', async () => {
    mockClipboardIO.captureSnapshot = mock(() => { throw new Error('OpenClipboard failed (Win32 error 5)'); });

    expect(await createManager().inject('private transcript')).toMatchObject({ kind: 'input-blocked', acceptedEvents: 0 });
    expect(mockClipboardIO.writeTransientText).not.toHaveBeenCalled();
  });

  it('does not stage over a copy made after the snapshot', async () => {
    mockClipboardIO.writeTransientText = mock((): TransientWrite => 'changed');

    expect((await createManager().inject('private transcript')).kind).toBe('clipboard-conflict');
    expect(mockInputSimulator.simulatePaste).not.toHaveBeenCalled();
    expect(mockClipboardIO.restoreSnapshot).not.toHaveBeenCalled();
  });

  it('serializes concurrent inject and stage operations (FIFO queue)', async () => {
    const executionOrder: string[] = [];
    let sequence = 1;
    mockClipboardMonitor.getSequenceNumber = mock(() => sequence);

    mockClipboardIO.writeText = mock((text: string) => {
      sequence += 1;
      executionOrder.push(`write:${text}`);
    });
    mockClipboardIO.writeTransientText = mock((text: string): TransientWrite => {
      sequence += 1;
      executionOrder.push(`transient:${text}`);
      return 'staged';
    });

    mockInputSimulator.simulatePaste = mock(() => {
      executionOrder.push('paste');
      return { acceptedEvents: 4 };
    });

    mockClipboardIO.restoreSnapshot = mock(() => {
      executionOrder.push('restore');
    });

    const manager = createManager();

    // Fire inject and stage concurrently
    const p1 = manager.inject('first');
    const p2 = manager.stage('second');
    const p3 = manager.inject('third');

    await Promise.all([p1, p2, p3]);
    await manager.flushRestore();

    // The deliberate copy replaced the first transcript, so only the third injection restores.
    expect(executionOrder).toEqual([
      'transient:first',
      'paste',
      'write:second',
      'transient:third',
      'paste',
      'restore',
    ]);
  });

  it('does not paste a newer clipboard owner copied during staging', async () => {
    let sequence = 1;
    mockClipboardMonitor.getSequenceNumber = mock(() => sequence);
    mockDelay = mock(async () => { sequence += 1; });

    expect((await createManager().inject('hello')).kind).toBe('clipboard-conflict');
    expect(mockInputSimulator.simulatePaste).not.toHaveBeenCalled();
    expect(mockClipboardIO.restoreSnapshot).not.toHaveBeenCalled();
  });

  it('leaves an unsupported clipboard format intact instead of staging over it', async () => {
    mockClipboardIO.captureSnapshot = mock(() => createClipboardSnapshot({ skippedFormats: ['application/private'] }));

    expect(await createManager().inject('hello')).toMatchObject({ kind: 'input-blocked', acceptedEvents: 0 });
    expect(mockClipboardIO.writeTransientText).not.toHaveBeenCalled();
    expect(mockInputSimulator.simulatePaste).not.toHaveBeenCalled();
  });

  for (const acceptedEvents of [0, 1]) {
    it(`restores at once when the paste key never went down (${acceptedEvents} accepted), so a manual paste cannot get the transcript`, async () => {
      mockInputSimulator.simulatePaste = mock(() => ({ acceptedEvents, errorCode: 5 }));

      const result = await createManager().inject('hello');

      expect(result).toMatchObject({ kind: 'input-blocked', acceptedEvents });
      expect(mockClipboardIO.restoreSnapshot).toHaveBeenCalledTimes(1);
    });
  }

  it('does not snapshot the previous transcript as the clipboard when restoring it failed', async () => {
    const fake = fakeClipboard();
    let locked = false;
    const restore = mockClipboardIO.restoreSnapshot;
    mockClipboardIO.restoreSnapshot = mock((snapshot: ClipboardSnapshot, sequence: number) => {
      if (locked) throw new Error('The clipboard was locked by another app.');
      restore(snapshot, sequence);
    });
    const stageTranscript = mockClipboardIO.writeTransientText;
    mockClipboardIO.writeTransientText = mock((text: string, sequence: number): TransientWrite => {
      if (locked) throw new Error('OpenClipboard failed (Win32 error 5)');
      return stageTranscript(text, sequence);
    });
    const manager = createManager();

    expect((await manager.inject('first')).kind).toBe('input-dispatched');
    locked = true; // another app takes the clipboard while the first paste's restore waits
    fake.restoreTimers[0]();
    await settle();
    // Both attempts failed, so the first transcript is still on the clipboard.
    expect(mockClipboardIO.restoreSnapshot).toHaveBeenCalledTimes(2);

    // The lock outlasts both restores, so the next Dictation is refused with Retry still safe.
    expect(await manager.inject('second')).toMatchObject({ kind: 'input-blocked', acceptedEvents: 0 });
    locked = false;
    expect((await manager.inject('second')).kind).toBe('input-dispatched');
    await manager.flushRestore();
    expect(fake.clipboard).toBe('original');
  });

  it('reports a timed restore that still fails after its retry', async () => {
    mockClipboardIO.restoreSnapshot = mock(() => { throw new Error('Clipboard is locked'); });
    const onRestoreFailed = mock(() => undefined);
    const manager = new ClipboardTransactionManager(
      mockClipboardIO, () => defaultTarget, () => ({ acceptedEvents: 4 }), () => 1, () => 'ctrl-v',
      { delayFn: mockDelay, onRestoreFailed },
    );

    expect((await manager.inject('hello')).kind).toBe('input-dispatched');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockClipboardIO.restoreSnapshot).toHaveBeenCalledTimes(2);
    expect(onRestoreFailed).toHaveBeenCalledTimes(1);
  });

  it('restores the clipboard when paste dispatch throws', async () => {
    mockInputSimulator.simulatePaste = mock(() => {
      throw new Error('SendInput failed');
    });

    const manager = createManager();
    const result = await manager.inject('hello');

    expect(result).toEqual({
      kind: 'error',
      message: 'Paste dispatch failed: SendInput failed',
    });
    await manager.flushRestore();
    expect(mockClipboardIO.restoreSnapshot).toHaveBeenCalledWith(createClipboardSnapshot(), 1);
  });

});
