// Dictation layer of the per-PR perf check: the Linux counterpart of eval/e2e-rig.ps1. Starts the built app on an
// X11 display with a throwaway profile, then for each clip presses F2, records 1.5 s of a test tone from Chromium's
// fake microphone, presses F2 again and waits for the text to land in a Tk text box. Transcription goes to a stub
// Whisper-compatible server that answers at once, so the numbers are the app's own overhead: hotkey, capture, release
// tail, delivery and paste.
//   bun scripts/perf/dictation.ts <app-dir> <out.json>
// Needs DISPLAY (Xvfb), xdotool, xprop (x11-utils) and python3-tk; the Perf workflow sets these up. The app's lifecycle
// marks (src/main/eval-timing.ts) and the rig's own press/release/observed times share CLOCK_MONOTONIC, so
// eval/timing.ts lines them up.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { dlopen, ptr } from 'bun:ffi';
import { correlate, parseMarks, summarize, type ClipClock, type Mark } from '../eval/timing';

const [appArg, out] = process.argv.slice(2);
if (!appArg || !out) throw new Error('usage: dictation.ts <app-dir> <out.json>');
const appDir = resolve(appArg);
// Clip 1 is the process's first Dictation and is reported apart; eval/timing.ts needs ten of the rest for a median,
// so two may lose a mark.
const CLIPS = 13;
const IDLE_SECONDS = 20;
const TEXT = 'Shuddhalekhan perf check.';
const SPEECH_MS = 1_500;

// Bun's process.hrtime counts from Bun's start; the app (Node) and the target (Python) read absolute CLOCK_MONOTONIC.
const libc = dlopen('libc.so.6', { clock_gettime: { args: ['i32', 'ptr'], returns: 'i32' } });
const timespec = new BigInt64Array(2);
const now = () => (libc.symbols.clock_gettime(1, ptr(timespec)), timespec[0] * 1_000_000_000n + timespec[1]);
const ms = (from: bigint, to: bigint) => Number(to - from) / 1e6;

async function until<T>(read: () => T | undefined, what: string, timeoutMs = 15_000): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await Bun.sleep(5);
  }
}

const run = async (...command: string[]) => {
  const child = Bun.spawn(command, { stdout: 'ignore', stderr: 'inherit' });
  if (await child.exited !== 0) throw new Error(`${command.join(' ')} failed`);
};

/**
 * A gliding tone, loud and varied enough to pass the app's silence gate, then 5 s of silence so the release tail ends
 * the way it does after real speech. 16 kHz PCM16; Chromium replays it from the start for each capture.
 */
function clip(): Uint8Array {
  const rate = 16_000;
  const samples = (rate * (SPEECH_MS + 5_000)) / 1000;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < (rate * SPEECH_MS) / 1000; i++) {
    const t = i / rate;
    wav.writeInt16LE(Math.round(Math.sin(2 * Math.PI * (180 + 120 * t) * t) * 0.3 * 32_767), 44 + i * 2);
  }
  return wav;
}

/**
 * The Tk text box Dictation pastes into. Prints every change with its CLOCK_MONOTONIC time; reads focus, clear,
 * copy <text> (take the clipboard, as a user who copied something) and clipboard (print what it holds) commands.
 */
const TARGET = `
import json, sys, time, tkinter as tk
root = tk.Tk(); root.title('perf-target'); root.geometry('640x60+0+0')
text = tk.StringVar(); entry = tk.Entry(root, textvariable=text); entry.pack(fill='x')
emit = lambda **value: print(json.dumps(value), flush=True)
text.trace_add('write', lambda *_: emit(ns=str(time.monotonic_ns()), text=text.get()))
def command(*_):
    line = sys.stdin.readline().strip()
    if line == 'clear': text.set('')
    if line == 'focus': root.focus_force(); entry.focus_set(); root.update(); emit(focused=True)
    if line.startswith('copy '): root.clipboard_clear(); root.clipboard_append(line[5:]); root.update(); emit(copied=line[5:])
    if line == 'clipboard':
        try: emit(clipboard=root.clipboard_get())
        except tk.TclError: emit(clipboard=None)
root.tk.createfilehandler(sys.stdin, tk.READABLE, command)
root.after(0, lambda: emit(ready=True))
root.mainloop()
`;

/** Pids of `root` and every descendant, from /proc. */
function tree(root: number): number[] {
  const parents = new Map<number, number[]>();
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const ppid = Number(readFileSync(`/proc/${entry}/stat`, 'utf8').split(') ')[1].split(' ')[1]);
      parents.set(ppid, [...(parents.get(ppid) ?? []), Number(entry)]);
    } catch { /* exited */ }
  }
  const pids = [root];
  for (let i = 0; i < pids.length; i++) pids.push(...(parents.get(pids[i]) ?? []));
  return pids;
}

/**
 * CPU ms (user + system, 100 Hz ticks, including children the tree already reaped) and proportional memory (PSS,
 * shared pages split) over the app's process tree.
 */
function usage(root: number) {
  let cpuMs = 0;
  let pssMb = 0;
  for (const pid of tree(root)) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
      cpuMs += (Number(stat[11]) + Number(stat[12]) + Number(stat[13]) + Number(stat[14])) * 10;
      pssMb += Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))?.[1] ?? 0) / 1024;
    } catch { /* exited */ }
  }
  return { cpuMs, pssMb };
}

const transcriber = Bun.serve({
  port: 0,
  fetch: (request) => request.method === 'POST' ? Response.json({ text: TEXT }) : new Response(null),
});

// An unpackaged app loads its windows from a renderer URL; serve the built renderer instead of a dev server.
const renderer = Bun.serve({
  port: 0,
  fetch: (request) => new Response(Bun.file(join(appDir, 'out', 'renderer', new URL(request.url).pathname.slice(1) || 'index.html'))),
});

const work = mkdtempSync(join(tmpdir(), 'shuddhalekhan-perf-dictation-'));
const profile = join(work, 'profile');
const timingLog = join(work, 'timing.jsonl');
const wav = join(work, 'clip.wav');
writeFileSync(wav, clip());
writeFileSync(timingLog, '');
await Bun.write(join(profile, 'shuddhalekhan-config.json'), JSON.stringify({
  onboarding: { status: 'complete' },
  setupChecklistDismissed: true,
  recordingSounds: false,
  dictation: { mode: 'batch', formatter: null },
  shortcutsMigrated: true,
  shortcuts: {
    dictation: { binding: { keyCode: 0x71, modifiers: [] }, activationMode: 'toggle' },
    agent: { binding: { keyCode: null, modifiers: ['alt', 'win'] }, activationMode: 'push-to-talk' },
  },
  transcription: { activeProvider: 'local-whisper-cpp', providers: { localWhisperCpp: { endpoint: `http://127.0.0.1:${transcriber.port}/inference` } } },
}));
const marks = (): Mark[] => parseMarks(readFileSync(timingLog, 'utf8'));
const markAfter = (event: string, after: bigint) => () => marks().find((mark) => mark.event === event && BigInt(mark.ns) >= after);

const target = Bun.spawn(['python3', '-c', TARGET], { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' });
const targetLines: Record<string, string>[] = [];
const decoder = new TextDecoder();
void (async () => {
  let buffer = '';
  for await (const bytes of target.stdout) {
    buffer += decoder.decode(bytes, { stream: true });
    for (let newline = buffer.indexOf('\n'); newline >= 0; newline = buffer.indexOf('\n')) {
      targetLines.push(JSON.parse(buffer.slice(0, newline)));
      buffer = buffer.slice(newline + 1);
    }
  }
})();
const tell = async (command: string, reply: (line: Record<string, string>) => unknown) => {
  const seen = targetLines.length;
  target.stdin.write(`${command}\n`);
  return until(() => targetLines.slice(seen).find(reply), `target ${command}`);
};

const electron: string = createRequire(join(appDir, 'package.json'))('electron');
const launched = now();
const app = Bun.spawn([electron, appDir, '--no-sandbox', '--ozone-platform=x11',
  '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}%noloop`], {
  cwd: appDir, stdout: 'inherit', stderr: 'inherit',
  // A throwaway HOME keeps Chromium's own data and single-instance lock away from a running copy of the app.
  env: { ...process.env, SHUDDHALEKHAN_PROFILE_DIR: profile, SHUDDHALEKHAN_TIMING_LOG: timingLog, XDG_SESSION_TYPE: 'x11', HOME: work,
    XDG_CONFIG_HOME: join(work, '.config'),
    ELECTRON_RENDERER_URL: `http://127.0.0.1:${renderer.port}/` },
});

try {
  await until(() => targetLines.find((line) => line.ready), 'the target window');
  // Real toolkits publish their PID, which the app uses to identify the Dictation target; Tk does not.
  const windows = Bun.spawnSync(['xdotool', 'search', '--sync', '--name', '^perf-target$']).stdout.toString().split('\n').filter(Boolean);
  for (const id of windows) await run('xprop', '-id', id, '-f', '_NET_WM_PID', '32c', '-set', '_NET_WM_PID', String(target.pid));
  const ready = await until(markAfter('shortcuts-ready', launched), 'the app to register its shortcuts', 60_000);
  const appReadyMs = ms(launched, BigInt(ready.ns));

  const clocks: ClipClock[] = [];
  const cpuBefore = usage(app.pid).cpuMs;
  for (let i = 0; i < CLIPS; i++) {
    await tell('focus', (line) => line.focused);
    await tell('clear', (line) => line.text === '');
    // Dictation pastes through the clipboard; what the user copied must survive it.
    const copied = `copied before clip ${i + 1}`;
    await tell(`copy ${copied}`, (line) => line.copied === copied);
    const seen = targetLines.length;
    const press = now();
    await run('xdotool', 'key', 'F2');
    await until(markAfter('capture-ready', press), `clip ${i + 1} capture`);
    await Bun.sleep(SPEECH_MS); // the length of the recording, not a wait for the app
    const release = now();
    await run('xdotool', 'key', 'F2');
    const observed = await until(() => targetLines.slice(seen).find((line) => line.text === TEXT), `clip ${i + 1} text in the target`);
    await until(markAfter('clipboard-restored', release), `clip ${i + 1} clipboard restore`);
    const { clipboard } = await tell('clipboard', (line) => 'clipboard' in line);
    if (clipboard !== copied) throw new Error(`Clip ${i + 1} left ${JSON.stringify(clipboard)} on the clipboard, not ${JSON.stringify(copied)}.`);
    clocks.push({ id: String(i + 1), pressNs: String(press), releaseNs: String(release), observedNs: observed.ns });
  }
  const cpuPerDictationMs = (usage(app.pid).cpuMs - cpuBefore) / CLIPS;

  // Idle after use, Settings closed: what the app costs while the user works elsewhere.
  await Bun.sleep(2_000);
  const idleBefore = usage(app.pid).cpuMs;
  await Bun.sleep(IDLE_SECONDS * 1000);
  const idle = usage(app.pid);

  const timings = correlate(clocks, marks());
  const p50 = (key: Exclude<keyof (typeof timings)[number], 'pasteAcceptedEvents'>) => summarize(timings.slice(1).map((clip) => clip[key])).p50;
  writeFileSync(out, `${JSON.stringify({
    layer: 'dictation',
    metrics: {
      'App start to shortcuts ready': { value: appReadyMs, unit: 'ms' },
      'Hotkey to pill shown (p50)': { value: p50('hotkeyToPillMs'), unit: 'ms' },
      'Hotkey to capture ready (p50)': { value: p50('hotkeyToCaptureReadyMs'), unit: 'ms' },
      'Stop to transcript (p50)': { value: p50('releaseToTranscriptMs'), unit: 'ms' },
      'Stop to paste dispatched (p50)': { value: p50('releaseToPasteDispatchMs'), unit: 'ms' },
      'Stop to text in target (p50)': { value: p50('releaseToObservedInsertMs'), unit: 'ms' },
      'Stop to clipboard restored (p50)': { value: p50('releaseToClipboardRestoredMs'), unit: 'ms' },
      'First Dictation: stop to text in target': { value: timings[0].releaseToObservedInsertMs, unit: 'ms' },
      'App CPU per Dictation': { value: cpuPerDictationMs, unit: 'ms' },
      'Idle CPU (Settings closed)': { value: ((idle.cpuMs - idleBefore) / (IDLE_SECONDS * 1000)) * 100, unit: '%' },
      'App memory after Dictation': { value: idle.pssMb, unit: 'MB' },
    },
    raw: { clocks, marks: marks() },
  }, null, 1)}\n`);
} catch (error) {
  // The marks so far say which step of the Dictation never happened.
  console.error(`App timing marks:\n${readFileSync(timingLog, 'utf8')}`);
  throw error;
} finally {
  for (const pid of tree(app.pid).reverse()) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  target.kill();
  transcriber.stop(true);
  renderer.stop(true);
  rmSync(work, { recursive: true, force: true });
}
process.exit(0);
