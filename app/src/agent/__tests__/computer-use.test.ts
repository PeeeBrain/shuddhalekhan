import { expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, watch, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { createComputerUseRun } from '../computer-use';
import type { ComputerUseConfig, ComputerUseToolName } from '../../shared/computer-use';

const fixture = join(import.meta.dir, 'fixtures', 'computer-use-server.ts');
const context = { messages: [], toolCallId: 'test', context: {} };
const linux = process.platform === 'linux' && process.env.CUA_PROCESS_TESTS === '1';

function withAdapter(executable: string, toolPolicies: ComputerUseConfig['toolPolicies'] = {}) {
  const abort = new AbortController();
  const config: ComputerUseConfig = { enabled: true, toolPolicies };
  const run = createComputerUseRun({
    executable, signal: abort.signal, getConfig: () => config,
    onToolStarted: () => undefined, onToolFinished: () => undefined,
  });
  async function call(name: ComputerUseToolName, args: unknown = {}) {
    const execute = run.tools[`native-computer__${name}`]?.execute;
    if (!execute) throw new Error(`${name} is unavailable`);
    return z.string().parse(await execute(args, context));
  }
  return { ...run, abort, call, config };
}

it.skipIf(!linux)('uses latest snapshot refs, applies live policies, and reaps the private MCP process on abort', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'native-mcp-fixture-'));
  const path = join(dir, 'server');
  const log = path + '.calls';
  writeFileSync(path, `#!${process.execPath}\nimport ${JSON.stringify(fixture)};\n`, { mode: 0o700 });
  const previousKey = process.env.NATIVE_FIXTURE_KEY;
  process.env.NATIVE_FIXTURE_KEY = 'private';
  // cu-bench's trace must never cost the model a result: here every append fails, as the path is a directory.
  const previousTrace = process.env.SHUDDHALEKHAN_CU_TRACE;
  process.env.SHUDDHALEKHAN_CU_TRACE = dir;
  const run = withAdapter(path);
  try {
    expect(existsSync(log)).toBe(false);
    expect(run.tools['native-computer__desktop_clipboard_get']).toBeUndefined();
    const result = await run.call('desktop_list_apps');
    const { home, pid, secretInherited } = z.object({
      data: z.object({ home: z.string(), pid: z.number(), secretInherited: z.boolean() }),
    }).parse(JSON.parse(result)).data;
    expect(secretInherited).toBe(false);
    expect(JSON.parse(result).data.privateMode).toBe(true);
    expect(statSync(home).mode & 0o777).toBe(0o700);
    expect(Object.keys(run.tools).some(name => /script|steps|browser|page|record|install|config|vnc/.test(name))).toBe(false);
    const target = { pid: 10, window_id: 20 };
    const first = await run.call('desktop_snapshot', target);
    expect(Buffer.byteLength(first)).toBeLessThanOrEqual(65536);
    expect(first).toContain('Save');
    expect(first).not.toContain('private');
    expect(first).toContain('s00000001:0');
    expect(await run.call('desktop_click', { element_token: 's00000001:9' })).toStartWith('STALE_REF');
    await run.call('desktop_snapshot', target);
    expect(await run.call('desktop_click', { element_token: 's00000001:0' })).toStartWith('STALE_REF');
    const click = { element_token: 's00000002:0' };
    expect(JSON.parse(await run.call('desktop_click', click)).data).toEqual({ ...target, ...click, delivery_mode: 'foreground' });
    run.config.toolPolicies.desktop_click = 'disabled';
    expect(await run.call('desktop_click', click)).toStartWith('COMPUTER_USE_DISABLED');
    const watching = watch(log);
    try {
      const enteredWait = new Promise<void>(resolve => {
        watching.on('change', () => {
          if (readFileSync(log, 'utf8').includes('list_windows\n')) resolve();
        });
      });
      const pending = run.call('desktop_list_windows');
      await enteredWait;
      run.abort.abort();
      expect(await pending).toMatch(/^COMPUTER_USE_FAILED:/);
      await run.close();
      expect(readFileSync(log, 'utf8')).toContain('cancelled');
      expect(existsSync(home)).toBe(false);
      expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      watching.close();
    }
  } finally {
    if (previousKey === undefined) delete process.env.NATIVE_FIXTURE_KEY;
    else process.env.NATIVE_FIXTURE_KEY = previousKey;
    if (previousTrace === undefined) delete process.env.SHUDDHALEKHAN_CU_TRACE;
    else process.env.SHUDDHALEKHAN_CU_TRACE = previousTrace;
    await run.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.skipIf(!linux)('drops a desktop reply that lands after Computer Use starts closing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'native-mcp-fixture-'));
  const path = join(dir, 'server-late');
  writeFileSync(path, `#!${process.execPath}\nimport ${JSON.stringify(fixture)};\n`, { mode: 0o700 });
  const run = withAdapter(path);
  try {
    await run.call('desktop_list_apps');
    const watching = watch(path + '.calls');
    const enteredWait = new Promise<void>(resolve => watching.on('change', () => {
      if (readFileSync(path + '.calls', 'utf8').includes('list_windows\n')) resolve();
    }));
    const pending = run.call('desktop_list_windows');
    await enteredWait;
    watching.close();
    const closed = run.close();
    expect(await pending).toMatch(/^COMPUTER_USE_DISABLED:/);
    await closed;
  } finally {
    await run.close().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }
});

it.skipIf(!linux)('fails the close but still removes window state when the helper dies mid-call', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'native-mcp-fixture-'));
  const path = join(dir, 'server-crash');
  writeFileSync(path, `#!${process.execPath}\nimport ${JSON.stringify(fixture)};\n`, { mode: 0o700 });
  const run = withAdapter(path);
  try {
    const { home } = z.object({ data: z.object({ home: z.string() }) }).parse(JSON.parse(await run.call('desktop_list_apps'))).data;
    expect(await run.call('desktop_list_windows')).toMatch(/^COMPUTER_USE_FAILED:/);
    // Its command may still be running, so the sidecar must fall back to its process group.
    await expect(run.close()).rejects.toThrow('did not stop');
    expect(existsSync(home)).toBe(false);
  } finally {
    await run.close().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }
});

it.skipIf(!linux)('fails closed when the MCP catalog is missing even a curated tool the model did not call', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'native-mcp-fixture-'));
  const path = join(dir, 'server-drift');
  writeFileSync(path, `#!${process.execPath}\nimport ${JSON.stringify(fixture)};\n`, { mode: 0o700 });
  const run = withAdapter(path);
  try {
    expect(await run.call('desktop_list_windows')).toMatch(/^CATALOG_MISMATCH:/);
    expect(existsSync(path + '.calls')).toBe(false);
  } finally {
    await run.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.skipIf(!linux)('returns clipboard text to the approved tool instead of the driver status message', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'native-mcp-fixture-'));
  const path = join(dir, 'server');
  writeFileSync(path, `#!${process.execPath}\nimport ${JSON.stringify(fixture)};\n`, { mode: 0o700 });
  const run = withAdapter(path, { desktop_clipboard_get: 'alwaysAsk' });
  try {
    expect(await run.call('desktop_clipboard_get')).toBe('Copied text');
  } finally {
    await run.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.skipIf(!linux)('allows an ordinary program name after launch is disabled during connection and restored', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'native-mcp-fixture-'));
  const path = join(dir, 'server');
  writeFileSync(path, `#!${process.execPath}\nimport ${JSON.stringify(fixture)};\n`, { mode: 0o700 });
  const run = withAdapter(path);
  try {
    run.config.toolPolicies.desktop_launch = 'disabled';
    await run.call('desktop_list_apps');
    expect(await run.call('desktop_launch', { name: 'Editor' })).toStartWith('COMPUTER_USE_DISABLED');
    run.config.toolPolicies.desktop_launch = 'alwaysAsk';
    for (const name of ['Notepad++', "Writer's Desk (Preview)", 'Writer’s Desk']) {
      expect(JSON.parse(await run.call('desktop_launch', { name })).data.name).toBe(name);
    }
    for (const name of ['Editor/bin', 'Editor\\bin', 'Editor\nrun']) {
      expect(await run.call('desktop_launch', { name })).toStartWith('INVALID_INPUT');
    }
  } finally {
    await run.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.skipIf(!linux)('keeps open documents beyond the model result limit visible to the benchmark', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'native-mcp-fixture-'));
  const path = join(dir, 'server-many');
  writeFileSync(path, `#!${process.execPath}\nimport ${JSON.stringify(fixture)};\n`, { mode: 0o700 });
  const run = withAdapter(path);
  try {
    expect(Buffer.byteLength(await run.call('desktop_list_windows'))).toBeLessThanOrEqual(65536);
    expect((await run.listWindows()).at(-1)?.app_name).toBe('kwrite');
  } finally {
    await run.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
