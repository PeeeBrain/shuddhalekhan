// Experiment A: can the agent's Chrome run as a headed window in the background without getting in the user's way?
// For each variant it opens a local page in the agent's Chrome and checks that the window never takes focus, and that
// screenshots, clicks, fills and key presses still work while the window is unfocused and while it is minimized.
// No model calls. A headed variant puts a real Chrome window on your desktop for about half a minute: keep working
// in another window and leave the Chrome window alone.
//
//   bun scripts/browser-spike/window-mode.ts [--variant headed|headless]... [--helper <agent-browser>] [--chrome-args <args>]
//
// --helper defaults to installing the pinned agent-browser into a temporary folder. --chrome-args go to Chrome as
// given (comma separated), e.g. --chrome-args=--ozone-platform=x11 to run through XWayland.
// Focus and minimize checks need KDE (KWin scripting, X11 or Wayland) or Windows; elsewhere they print SKIP.
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { installBrowserUse } from '../../src/main/browser-use';

const run = promisify(execFile);
const { values } = parseArgs({ options: {
  variant: { type: 'string', multiple: true, default: ['headless', 'headed'] },
  helper: { type: 'string' },
  'chrome-args': { type: 'string' },
} });

type Window = { caption: string; minimized: boolean } | null;
type Probe = { active(): Promise<Window>; find(marker: string, minimize?: boolean): Promise<Window> };

/** KWin runs a script that reports back with a D-Bus call to a name nobody owns; dbus-monitor captures it. */
function kwinProbe(): Probe {
  async function report(expression: string): Promise<Window> {
    const name = `slspike${Math.random().toString(36).slice(2, 10)}`;
    const file = join(tmpdir(), `${name}.js`);
    writeFileSync(file, `const all = workspace.windowList ? workspace.windowList() : workspace.clientList();
const active = workspace.activeWindow || workspace.activeClient;
const describe = w => w ? { caption: w.caption, minimized: w.minimized } : null;
callDBus("org.slspike.Nobody", "/${name}", "org.slspike.Probe", "report", JSON.stringify(${expression}));`);
    const monitor = spawn('dbus-monitor', ['--session', `path='/${name}'`]);
    let output = '';
    monitor.stdout.on('data', chunk => { output += chunk; });
    const kwin = (path: string, method: string, ...args: string[]) => run('gdbus', ['call', '--session', '--dest', 'org.kde.KWin', '--object-path', path, '--method', method, ...args]);
    try {
      await Bun.sleep(300);
      const { stdout } = await kwin('/Scripting', 'org.kde.kwin.Scripting.loadScript', file, name);
      await kwin(`/Scripting/Script${stdout.match(/\d+/)?.[0]}`, 'org.kde.kwin.Script.run');
      await Bun.sleep(500);
      await kwin('/Scripting', 'org.kde.kwin.Scripting.unloadScript', name);
      const line = output.slice(output.indexOf('member=report')).split('\n').map(text => text.trim()).find(text => text.startsWith('string "'));
      if (!line) throw new Error('KWin did not report back');
      return JSON.parse(line.slice('string "'.length, -1));
    } finally {
      monitor.kill();
      rmSync(file, { force: true });
    }
  }
  return {
    active: () => report('describe(active)'),
    find: (marker, minimize) => report(`(() => { const w = all.find(w => w.caption.includes(${JSON.stringify(marker)}));
      ${minimize ? 'if (w) w.minimized = true;' : ''} return describe(w); })()`),
  };
}

/** user32 through PowerShell: the foreground window, and the agent's Chrome window found by its title. */
function windowsProbe(): Probe {
  const prelude = `Add-Type @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class W {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  public delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(Each e, IntPtr l);
  public static string Title(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }
}
'@
function Describe($h) { if ($h -eq [IntPtr]::Zero) { 'null' } else { @{ caption = [W]::Title($h); minimized = [W]::IsIconic($h) } | ConvertTo-Json -Compress } }`;
  const report = async (body: string): Promise<Window> => {
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `${prelude}\n${body}`]);
    return JSON.parse(stdout.trim());
  };
  return {
    active: () => report('Describe ([W]::GetForegroundWindow())'),
    find: (marker, minimize) => report(`$found = [IntPtr]::Zero
[W]::EnumWindows({ param($h, $l) if ([W]::Title($h).Contains(${JSON.stringify(marker)})) { $script:found = $h; return $false }; return $true }, [IntPtr]::Zero) | Out-Null
${minimize ? 'if ($found -ne [IntPtr]::Zero) { [W]::ShowWindow($found, 6) | Out-Null; Start-Sleep -Milliseconds 300 }' : ''}
Describe $found`),
  };
}

const probe: Probe | null = process.platform === 'win32' ? windowsProbe()
  : process.platform === 'linux' && process.env.XDG_CURRENT_DESKTOP?.includes('KDE') ? kwinProbe() : null;

// The page: a noise canvas so a real render is a large JPEG and a blank one is small, a form, and a key counter.
const page = (marker: string) => `<!doctype html><title>${marker}</title>
<canvas id=noise width=640 height=360></canvas>
<p><label>Name <input id=field></label> <button id=go>Go</button></p>
<p>Out: <span id=out></span> Enter presses: <span id=keys>0</span></p>
<script>
const c = document.getElementById('noise').getContext('2d'), d = c.createImageData(640, 360);
for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : Math.random() * 255;
c.putImageData(d, 0, 0);
go.onclick = () => { out.textContent = field.value; };
document.onkeydown = e => { if (e.key === 'Enter') keys.textContent = String(Number(keys.textContent) + 1); };
</script>`;

type Row = { check: string; result: 'PASS' | 'FAIL' | 'SKIP'; detail: string };

async function runVariant(helper: string, variant: string): Promise<Row[]> {
  const marker = `SL-SPIKE-${Math.random().toString(36).slice(2, 8)}`;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(page(marker), { headers: { 'content-type': 'text/html' } }) });
  // Short on purpose: the daemon's socket lives here.
  const state = mkdtempSync(join(tmpdir(), 'sl-ws-'));
  const env = {
    ...process.env,
    AGENT_BROWSER_SESSION: 'spike',
    AGENT_BROWSER_SOCKET_DIR: state,
    AGENT_BROWSER_PROFILE: join(state, 'profile'),
    AGENT_BROWSER_HEADED: variant === 'headed' ? '1' : '0',
    AGENT_BROWSER_NO_VERSION_CHECK: '1',
    ...(values['chrome-args'] ? { AGENT_BROWSER_ARGS: values['chrome-args'] } : {}),
  };
  const browser = async (...args: string[]) => (await run(helper, ['--json', ...args], { env, timeout: 30_000 })).stdout;
  const rows: Row[] = [];
  const add = (check: string, ok: boolean | null, detail = '') => rows.push({ check, result: ok === null ? 'SKIP' : ok ? 'PASS' : 'FAIL', detail });
  const attempt = async <T>(check: string, action: () => Promise<T>): Promise<T | undefined> => {
    try { return await action(); } catch (error) { add(check, false, String(error).split('\n')[0]!.slice(0, 160)); return undefined; }
  };

  const before = probe ? await probe.active() : null;
  const focus = async (when: string) => {
    if (!probe) return add(`focus kept ${when}`, null, 'no window probe on this desktop');
    const active = await probe.active();
    add(`focus kept ${when}`, !active?.caption.includes(marker), `active: ${active?.caption ?? 'none'}`);
  };
  const look = async (when: string) => {
    const file = join(state, `${when.replaceAll(' ', '-')}.jpg`);
    const started = Date.now();
    const output = await attempt(`screenshot ${when}`, () => browser('screenshot', file, '--annotate', '--screenshot-format', 'jpeg', '--screenshot-quality', '70'));
    if (output === undefined) return;
    const labels = (JSON.parse(output).data?.annotations ?? []).length;
    const bytes = statSync(file).size;
    // Noise at quality 70 is well over 100 KB; a blank or black frame of the same size is a few KB.
    add(`screenshot ${when}`, bytes > 60_000 && labels >= 2, `${bytes} bytes, ${labels} labels, ${Date.now() - started} ms`);
  };
  const act = async (when: string, value: string) => {
    const done = await attempt(`fill and click ${when}`, async () => {
      await browser('fill', '#field', value);
      await browser('click', '#go');
      await browser('press', 'Enter');
      return JSON.parse(await browser('eval', '[out.textContent, keys.textContent].join("|")')).data?.result;
    });
    if (done === undefined) return;
    const [out, keys] = String(done).split('|');
    add(`fill and click ${when}`, out === value, `page shows "${out}"`);
    add(`key press ${when}`, Number(keys) >= 1, `${keys} Enter presses reached the page`);
  };

  try {
    if (await attempt('open', () => browser('open', `http://127.0.0.1:${server.port}/`)) === undefined) return rows;
    await Bun.sleep(1500);
    await focus('after launch');
    await look('unfocused');
    await act('unfocused', 'first');
    await focus('after actions');
    if (variant !== 'headed') {
      add('minimized', null, 'headless has no window');
    } else if (!probe) {
      add('minimized', null, 'no window probe on this desktop');
    } else {
      const window = await probe.find(marker, true);
      await Bun.sleep(1000);
      const minimized = await probe.find(marker);
      add('window minimizes', !!minimized?.minimized, window ? `caption: ${window.caption}` : 'agent window not found');
      if (minimized?.minimized) {
        await look('minimized');
        await act('minimized', 'second');
        const after = await probe.find(marker);
        add('stays minimized after actions', !!after?.minimized);
        await focus('after minimized actions');
      }
    }
    if (probe && before) {
      const after = await probe.active();
      add('user window still active', after?.caption === before.caption, `before: ${before.caption} / after: ${after?.caption ?? 'none'}`);
    }
    return rows;
  } finally {
    await browser('close').catch(() => undefined);
    server.stop();
    rmSync(state, { recursive: true, force: true });
  }
}

let helper = values.helper;
let installRoot: string | undefined;
if (!helper) {
  installRoot = mkdtempSync(join(tmpdir(), 'sl-ab-install-'));
  helper = await installBrowserUse(installRoot, AbortSignal.timeout(300_000)) ?? undefined;
  if (!helper) throw new Error(`agent-browser has no release for ${process.platform}-${process.arch}.`);
}

let failed = false;
try {
  for (const variant of values.variant) {
    console.log(`\n== ${variant}${values['chrome-args'] ? ` (${values['chrome-args']})` : ''} on ${process.platform} ${process.env.XDG_SESSION_TYPE ?? ''}`);
    const rows = await runVariant(helper, variant);
    for (const row of rows) console.log(`${row.result.padEnd(4)}  ${row.check.padEnd(32)} ${row.detail}`);
    const verdict = rows.some(row => row.result === 'FAIL') ? 'FAIL' : 'PASS';
    failed ||= verdict === 'FAIL';
    console.log(`${variant}: ${verdict}`);
  }
} finally {
  if (installRoot) rmSync(installRoot, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
