import { afterAll, beforeAll, describe, expect, it, mock, spyOn } from 'bun:test';
import fs from 'fs';
import * as fsModule from 'fs';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { electronMock, installElectronMock } from '../../test/electron-mock';

// The real electron-store on a real file: config.test.ts mocks the store with a Map, which cannot see file reads.
installElectronMock();

const profileDirectory = mkdtempSync(join(tmpdir(), 'shuddhalekhan-config-cache-'));
const settingsPath = join(profileDirectory, 'shuddhalekhan-config.json');
const previousProfileDirectory = process.env.SHUDDHALEKHAN_PROFILE_DIR;

type ConfigModule = typeof import('../config');
let config: ConfigModule;
// atomically captures fs.renameSync when conf loads, so the failure switch must be installed before that. It passes
// through unless a test raises it, and stays installed for the rest of the process.
let failRenames = false;
const realRenameSync = fs.renameSync;
spyOn(fs, 'renameSync').mockImplementation(((...args: Parameters<typeof fs.renameSync>) => {
  if (failRenames) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
  return realRenameSync(...args);
}) as typeof fs.renameSync);

beforeAll(async () => {
  process.env.SHUDDHALEKHAN_PROFILE_DIR = profileDirectory;
  electronMock.app.getPath.mockReturnValue(profileDirectory);
  // electron-store's constructor takes the renderer path when ipcRenderer exists and asks it for the app data; answer
  // that request for the one construction this file makes, and remove the answer afterwards.
  Object.assign(electronMock.ipcRenderer, { sendSync: () => ({ defaultCwd: profileDirectory, appVersion: '4.0.0' }) });
  // Other test files register stand-ins for 'electron-store' that bun keeps after they finish, and a module mock by
  // path does not reach this file either. Load the real class under a distinct module key, point config.ts at it,
  // then put back whatever 'electron-store' resolved to before, so this file leaves no mock behind.
  const registeredStore = (await import('electron-store')).default;
  const realStore = (await import(`${require.resolve('electron-store')}?real-store`)).default;
  mock.module('electron-store', () => ({ default: realStore }));
  try {
    // A query string gives this file its own module instance, so no other test's electron-store mock can answer.
    const freshInstance: string = '../config?config-cache-real-store';
    config = (await import(freshInstance)) as ConfigModule;
  } finally {
    mock.module('electron-store', () => ({ default: registeredStore }));
    delete (electronMock.ipcRenderer as { sendSync?: unknown }).sendSync;
  }
});

afterAll(() => {
  if (previousProfileDirectory === undefined) delete process.env.SHUDDHALEKHAN_PROFILE_DIR;
  else process.env.SHUDDHALEKHAN_PROFILE_DIR = previousProfileDirectory;
  electronMock.app.getPath.mockReturnValue('/home/tester');
  rmSync(profileDirectory, { recursive: true, force: true });
});

/** Counts the reads of the settings file made while `run` executes; the file is read for real. */
function countSettingsReads(run: () => void): number {
  const realReadFileSync = fs.readFileSync;
  let reads = 0;
  const spy = spyOn(fs, 'readFileSync').mockImplementation(((...args: Parameters<typeof fs.readFileSync>) => {
    if (String(args[0]) === settingsPath) reads++;
    return realReadFileSync(...args);
  }) as typeof fs.readFileSync);
  try {
    run();
  } finally {
    spy.mockRestore();
  }
  return reads;
}

/** Runs `run` as if the settings file had been unchanged for a minute, so its snapshot may be reused. */
function afterSettledWindow<T>(run: () => T): T {
  const spy = spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
  try {
    return run();
  } finally {
    spy.mockRestore();
  }
}

describe('getConfig settings cache', () => {
  it('reads the settings file once, not once per field, for repeated keypress-path calls', () => {
    afterSettledWindow(() => {
      const firstRead = countSettingsReads(() => config.getConfig());
      expect(firstRead).toBeGreaterThan(0);
      const repeatedReads = countSettingsReads(() => {
        for (let call = 0; call < 20; call++) config.getConfig();
      });
      expect(repeatedReads).toBe(0);
    });
  });

  it('shows a setConfig write to the next getConfig call', () => {
    // Only a settled file is cached, so without this window the read below would never meet the snapshot.
    afterSettledWindow(() => {
      config.getConfig();
      config.setConfig('selectedDeviceId', 'written-by-this-process');
      expect(config.getConfig().selectedDeviceId).toBe('written-by-this-process');
    });
  });

  it('shows an edit of the settings file by another process to the next getConfig call', () => {
    afterSettledWindow(() => {
      config.getConfig();
      const stored = JSON.parse(readFileSync(settingsPath, 'utf8'));
      stored.selectedDeviceId = 'edited-by-hand-with-a-longer-name';
      writeFileSync(settingsPath, JSON.stringify(stored, null, '\t'));
      expect(config.getConfig().selectedDeviceId).toBe('edited-by-hand-with-a-longer-name');
    });
  });

  it('shows a same-size edit of a just-written file even when it reports identical timestamps and inode', () => {
    config.setConfig('selectedDeviceId', 'mic-one');
    const identity = fsModule.statSync(settingsPath, { bigint: true });
    const realStatSync = fsModule.statSync;
    // config.ts imports statSync by name, which only a namespace spy intercepts.
    const spy = spyOn(fsModule, 'statSync').mockImplementation(((...args: Parameters<typeof fs.statSync>) =>
      args[0] === settingsPath ? identity : realStatSync(...args)) as typeof fs.statSync);
    try {
      expect(config.getConfig().selectedDeviceId).toBe('mic-one');
      const stored = JSON.parse(readFileSync(settingsPath, 'utf8'));
      stored.selectedDeviceId = 'mic-two';
      writeFileSync(settingsPath, JSON.stringify(stored, null, '\t'));
      expect(config.getConfig().selectedDeviceId).toBe('mic-two');
    } finally {
      spy.mockRestore();
    }
  });

  it('leaves the next getConfig on the file as it is when a write fails', () => {
    config.setConfig('selectedDeviceId', 'before-failed-write');
    config.getConfig();
    failRenames = true;
    try {
      expect(() => config.setConfig('selectedDeviceId', 'never-saved')).toThrow('ENOSPC');
    } finally {
      failRenames = false;
    }
    expect(config.getConfig().selectedDeviceId).toBe('before-failed-write');
  });

  it('does not remember a read or stat failure, and a corrupt file throws until it is repaired', () => {
    config.setConfig('selectedDeviceId', 'before-read-failure');
    const realReadFileSync = fs.readFileSync;
    const read = spyOn(fs, 'readFileSync').mockImplementationOnce(((...args: Parameters<typeof fs.readFileSync>) => {
      if (String(args[0]) === settingsPath) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      return realReadFileSync(...args);
    }) as typeof fs.readFileSync);
    try {
      expect(() => config.getConfig()).toThrow('EBUSY');
    } finally {
      read.mockRestore();
    }
    expect(config.getConfig().selectedDeviceId).toBe('before-read-failure');

    const stat = spyOn(fsModule, 'statSync').mockImplementation((() => {
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    }) as typeof fs.statSync);
    try {
      expect(config.getConfig().selectedDeviceId).toBe('before-read-failure');
    } finally {
      stat.mockRestore();
    }

    writeFileSync(settingsPath, '{"selectedDeviceId": "half-written');
    expect(() => config.getConfig()).toThrow(SyntaxError);
    writeFileSync(settingsPath, JSON.stringify({ selectedDeviceId: 'repaired' }));
    expect(config.getConfig().selectedDeviceId).toBe('repaired');
  });

  it('hands each caller its own copy, so a mutation cannot reach the next call', () => {
    config.setConfig('dictionary', ['Shuddhalekhan']);
    afterSettledWindow(() => {
      config.getConfig().dictionary.push('mutated by a caller');
      // Without a file read, the second call can only come from the shared snapshot.
      const reads = countSettingsReads(() => expect(config.getConfig().dictionary).toEqual(['Shuddhalekhan']));
      expect(reads).toBe(0);
    });
  });
});
