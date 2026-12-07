import { expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, watch, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { createComputerUseRun } from '../computer-use';
import type { ComputerUseConfig, ComputerUseToolName } from '../../shared/computer-use';

const fixture = join(import.meta.dir, 'fixtures', 'computer-use-server.ts');
const context = { messages: [], toolCallId: 'test', context: {} };
const linux = process.platform === 'linux';

function withAdapter(executable: string) {
  const abort = new AbortController();
  const config: ComputerUseConfig = { enabled: true, toolPolicies: {} };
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
  const run = withAdapter(path);
  try {
    expect(existsSync(log)).toBe(false);
    expect(run.tools['native-computer__desktop_clipboard_get']).toBeUndefined();
    const result = await run.call('desktop_list_apps');
    const { home, pid, secretInherited } = z.object({
      data: z.object({ home: z.string(), pid: z.number(), secretInherited: z.boolean() }),
    }).parse(JSON.parse(result)).data;
    expect(secretInherited).toBe(false);
    // agent-desktop secures a home it creates itself; Windows refuses one that already exists.
    expect(existsSync(home)).toBe(false);
    expect(statSync(dirname(home)).mode & 0o777).toBe(0o700);
    // A malformed result fails that call only; the session keeps working.
    expect(await run.call('desktop_list_windows')).toMatch(/^INVALID_RESULT:/);
    const target = { app: 'Fixture', window_id: '1' };
    // The model cannot pick a shallow read; every read asks for depth 12.
    expect(await run.call('desktop_snapshot', { ...target, max_depth: 3 })).toMatch(/^INVALID_INPUT:/);
    await run.call('desktop_snapshot', target);
    // The model never sees closed menus (hidden on Linux, offscreen on Windows), keeps off-screen elements it can scroll to,
    // and sees a toolkit id only as an unnamed control's label. A long field, even one JSON must escape, is cut inside its
    // own line, so its element keeps its ref and the elements after it still show. A window past 64 KiB is cut at a whole line.
    const row = ` row "row 1" value=${JSON.stringify('r'.repeat(16 * 1024))} +${20_000 - 16 * 1024} chars not shown @snap2:e6`;
    expect(await run.call('desktop_snapshot', target)).toBe([
      '"" window "":',
      'window "Fixture" @snap2:e1',
      ' cell "far-down.txt" (hidden)',
      ' textfield value="See @snap2:e10 here" placeholder="First name" @snap2:e2 id="FirstName"',
      ` document value=${JSON.stringify('\u0001'.repeat(2730))} +${70_000 - 2730} chars not shown @snap2:e3`,
      ` textfield description=${JSON.stringify('d'.repeat(1024))} +${70_000 - 1024} chars not shown @snap2:e4`,
      ' button "OK" @snap2:e5',
      ' checkbox "Remember me" @snap2:e9 (offscreen)',
      ' button "Below" @snap2:e11 (hidden offscreen)',
      row, row.replace('row 1', 'row 2').replace('e6', 'e7'),
    ].join('\n') + '\n[Computer Use result truncated at 64 KiB. Use desktop_find to reach the part you need.]');
    expect(await run.call('desktop_click', { ref_id: '@snap1:e1' })).toMatch(/^STALE_REF:/);
    expect(await run.call('desktop_click', { ref_id: '@snap2:e99' })).toMatch(/^STALE_REF:/);
    // Refs the model was not shown are refused: a closed menu's (even when a field's text names it), and one on a line the 64 KiB cut dropped.
    expect(await run.call('desktop_click', { ref_id: '@snap2:e10' })).toMatch(/^STALE_REF:/);
    expect(await run.call('desktop_click', { ref_id: '@snap2:e8' })).toMatch(/^STALE_REF:/);
    // An offscreen control the helper may scroll into view keeps its ref.
    expect(await run.call('desktop_scroll_to', { ref_id: '@snap2:e9' })).toContain('"ok":true');
    expect(await run.call('desktop_launch', { app: 'Fixture', args: ['unexpected'] })).toMatch(/^INVALID_INPUT:/);
    run.config.toolPolicies.desktop_click = 'disabled';
    expect(await run.call('desktop_click', { ref_id: '@snap2:e1' })).toMatch(/^COMPUTER_USE_DISABLED:/);
    run.config.toolPolicies.desktop_click = 'alwaysAllow';
    expect(await run.call('desktop_click', { ref_id: '@snap2:e1' })).toContain('"ok":true');
    // Save As and other dialog openers time out while the dialog is open; the model is told where to look.
    expect(await run.call('desktop_click', { ref_id: '@snap2:e2' })).toContain('List windows and check the result before clicking again');
    // Any other failure keeps its own code and gets no dialog hint, whatever disposition the helper sends.
    const failed = await run.call('desktop_click', { ref_id: '@snap2:e5' });
    expect(failed).toContain('"code":"ACTION_FAILED"');
    expect(failed).not.toContain('List windows');
    // A find match the model was shown is actionable, even after a huge ref-less context match. A ref-less match
    // shows up to 16 KiB of text, since find is the only way to read it. The helper decides what it can scroll to.
    const found = await run.call('desktop_find', { ...target, name: 'Search' });
    expect(found).toContain(`\nstatic_text ${JSON.stringify('s'.repeat(2048))}\n`);
    expect(found).toContain('\ntextfield "Search" @find1:e2\n');
    expect(await run.call('desktop_scroll_to', { ref_id: '@find1:e3' })).toContain('"ok":true');
    expect(await run.call('desktop_click', { ref_id: '@find1:e2' })).toContain('"ok":true');
    // The model learns that more matches exist, and a match the 64 KiB cut dropped cannot be acted on.
    const many = await run.call('desktop_find', { ...target, name: 'Item' });
    expect(many).toStartWith('30 of 45 matches (narrow the search with role, name or text for the rest):\n');
    expect(many).toEndWith('\n[Computer Use result truncated at 64 KiB. Narrow the search with role, name or text.]');
    expect(many).toContain(' @find3:e21\n');
    expect(await run.call('desktop_click', { ref_id: '@find3:e21' })).toContain('"ok":true');
    expect(await run.call('desktop_click', { ref_id: '@find3:e22' })).toMatch(/^STALE_REF:/);
    // Without a snapshot id the matches still read as lines, but no ref can be trusted.
    expect(await run.call('desktop_find', { ...target, name: 'Orphan' })).toBe('1 matches:\nbutton "Orphan" @find4:e1');
    expect(await run.call('desktop_click', { ref_id: '@find4:e1' })).toMatch(/^STALE_REF:/);
    expect(await run.call('desktop_find', { ...target, role: 'slider' })).toBe('0 matches. Roles in this window: button textfield');

    const watching = watch(log);
    try {
      const enteredWait = new Promise<void>(resolve => {
        watching.on('change', () => {
          if (readFileSync(log, 'utf8').includes('desktop_wait\n')) resolve();
        });
      });
      const pending = run.call('desktop_wait', { element: '@snap2:e1' });
      await enteredWait;
      run.abort.abort();
      expect(await pending).toMatch(/^COMPUTER_USE_FAILED:/);
      await run.close();
      expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual([
        'desktop_list_apps', 'desktop_list_windows', 'desktop_snapshot', 'desktop_snapshot', 'desktop_scroll_to', 'desktop_click', 'desktop_click', 'desktop_click', 'desktop_find', 'desktop_scroll_to', 'desktop_click', 'desktop_find', 'desktop_click', 'desktop_find', 'desktop_find', 'desktop_wait', 'cancelled',
      ]);
      expect(existsSync(dirname(home))).toBe(false);
      expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      watching.close();
    }
  } finally {
    if (previousKey === undefined) delete process.env.NATIVE_FIXTURE_KEY;
    else process.env.NATIVE_FIXTURE_KEY = previousKey;
    await run.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.skipIf(process.platform !== 'win32')('passes a full program path to launch on Windows, and fails fast when the helper cannot start', async () => {
  // Smart App Control blocking the helper looks the same as a missing file: the process never starts.
  const run = withAdapter(join(tmpdir(), 'missing-agent-desktop.exe'));
  try {
    expect(await run.call('desktop_launch', { app: 'C:\\Program Files/x.exe' })).toMatch(/^INVALID_INPUT:/);
    expect(await run.call('desktop_launch', { app: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' }))
      .toMatch(/^COMPUTER_USE_FAILED:/);
  } finally {
    await run.close().catch(() => undefined);
  }
});

it.skipIf(!linux)('drops a desktop reply that lands after Computer Use starts closing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'native-mcp-fixture-'));
  const path = join(dir, 'server-late');
  writeFileSync(path, `#!${process.execPath}\nimport ${JSON.stringify(fixture)};\n`, { mode: 0o700 });
  const run = withAdapter(path);
  try {
    await run.call('desktop_list_apps');
    await run.call('desktop_snapshot', { app: 'Fixture', window_id: '1' });
    const watching = watch(path + '.calls');
    const enteredWait = new Promise<void>(resolve => watching.on('change', () => {
      if (readFileSync(path + '.calls', 'utf8').includes('desktop_wait\n')) resolve();
    }));
    const pending = run.call('desktop_wait', { element: '@snap1:e1' });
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
    await run.call('desktop_snapshot', { app: 'Fixture', window_id: '1' });
    expect(await run.call('desktop_wait', { element: '@snap1:e1' })).toMatch(/^COMPUTER_USE_FAILED:/);
    // Its command may still be running, so the sidecar must fall back to its process group.
    await expect(run.close()).rejects.toThrow('did not stop');
    expect(existsSync(dirname(home))).toBe(false);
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

it.skipIf(!linux)("keeps a desktop call's result when cu-bench's trace cannot be written", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'native-mcp-fixture-'));
  const path = join(dir, 'server');
  writeFileSync(path, `#!${process.execPath}\nimport ${JSON.stringify(fixture)};\n`, { mode: 0o700 });
  const run = withAdapter(path);
  process.env.SHUDDHALEKHAN_CU_TRACE = dir; // a directory: every append fails
  try {
    expect(await run.call('desktop_list_apps')).toContain('"ok":true');
  } finally {
    delete process.env.SHUDDHALEKHAN_CU_TRACE;
    await run.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
