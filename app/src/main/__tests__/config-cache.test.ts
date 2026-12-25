import { afterAll, beforeAll, describe, expect, it, mock, spyOn } from 'bun:test';
import fs from 'fs';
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
// electron-store takes the renderer path when ipcRenderer exists, and the mock's has no sendSync; it is read once on load.
const realIpcRenderer = electronMock.ipcRenderer;

beforeAll(async () => {
  // Other test files mock electron-store with stand-ins that bun keeps registered; clear them to load the real store.
  mock.restore();
  installElectronMock();
  process.env.SHUDDHALEKHAN_PROFILE_DIR = profileDirectory;
  electronMock.app.getPath.mockReturnValue(profileDirectory);
  Object.assign(electronMock, { ipcRenderer: undefined });
  // A query string gives this file its own module instance, so no other test's electron-store mock can answer.
  const freshInstance: string = '../config?config-cache-real-store';
  config = (await import(freshInstance)) as ConfigModule;
  Object.assign(electronMock, { ipcRenderer: realIpcRenderer });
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

describe('getConfig settings cache', () => {
  it('reads the settings file once, not once per field, for repeated keypress-path calls', () => {
    const firstRead = countSettingsReads(() => config.getConfig());
    expect(firstRead).toBeGreaterThan(0);
    const repeatedReads = countSettingsReads(() => {
      for (let call = 0; call < 20; call++) config.getConfig();
    });
    expect(repeatedReads).toBe(0);
  });

  it('shows a setConfig write to the next getConfig call', () => {
    config.getConfig();
    config.setConfig('selectedDeviceId', 'written-by-this-process');
    expect(config.getConfig().selectedDeviceId).toBe('written-by-this-process');
  });

  it('shows an edit of the settings file by another process to the next getConfig call', () => {
    config.getConfig();
    const stored = JSON.parse(readFileSync(settingsPath, 'utf8'));
    stored.selectedDeviceId = 'edited-by-hand-with-a-longer-name';
    writeFileSync(settingsPath, JSON.stringify(stored, null, '\t'));
    expect(config.getConfig().selectedDeviceId).toBe('edited-by-hand-with-a-longer-name');
  });
});
