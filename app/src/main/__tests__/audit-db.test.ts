import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { electronMock, installElectronMock, resetElectronMock } from '../../test/electron-mock';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AgentAuditStore } from '../../agent/audit';

const originalAppData = process.env.APPDATA;
const originalAuditDir = process.env.SHUDDHALEKHAN_AUDIT_DIR;
installElectronMock();
// Imported after the mock, which audit-db needs in place of Electron.
const { closeDb, getAuditRunDetail, getAuditRuns } = await import('../audit-db');

describe('Agent History reads the sidecar audit', () => {
  let appData: string;
  beforeEach(() => {
    resetElectronMock();
    delete process.env.SHUDDHALEKHAN_AUDIT_DIR;
    appData = mkdtempSync(join(tmpdir(), 'audit-path-'));
    process.env.APPDATA = appData;
    electronMock.app.getPath.mockImplementation((name: string) =>
      name === 'appData' ? appData : join(appData, '@shuddhalekhan', 'app')
    );
  });

  afterEach(() => {
    rmSync(appData, { recursive: true, force: true });
    if (originalAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = originalAppData;
    if (originalAuditDir === undefined) delete process.env.SHUDDHALEKHAN_AUDIT_DIR;
    else process.env.SHUDDHALEKHAN_AUDIT_DIR = originalAuditDir;
  });

  it('reads sidecar runs when Linux userData differs from the persistent store', () => {
    delete process.env.APPDATA;

    // Match the environment supplied by agent-sidecar.ts, without leaking it to main.
    process.env.SHUDDHALEKHAN_AUDIT_DIR = join(appData, 'Shuddhalekhan');
    const store = new AgentAuditStore();
    store.record('linux-run', 'run_started', { transcript: 'hello from Linux' });
    store.record('linux-run', 'run_completed', {});
    store.close();
    delete process.env.SHUDDHALEKHAN_AUDIT_DIR;

    try {
      expect(getAuditRuns().map(run => run.agentRunId)).toEqual(['linux-run']);
      expect(getAuditRunDetail('linux-run').events.map(event => event.eventType))
        .toEqual(['run_started', 'run_completed']);
    } finally {
      closeDb();
    }
  });
});
