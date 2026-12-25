// Temporary: the Windows counterpart of app/scripts/perf/dictation.ts, for checking the 10x Win Hunt PRs.
//   bun rig.ts <label> <app-dir> settings|cloud [clips]
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [label, appArg, mode, clipsArg = '6'] = process.argv.slice(2);
const appDir = resolve(appArg!); const CLIPS = Number(clipsArg);
const SPEECH_MS = mode === 'cloud' ? 10_500 : 1_500;
const TEXT = 'Shuddhalekhan perf check.';
async function until<T>(read: () => T | undefined, what: string, timeoutMs = 20_000): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  for (;;) { const v = read(); if (v !== undefined && v !== false) return v; if (performance.now() > deadline) throw new Error(`Timed out waiting for ${what}.`); await Bun.sleep(5); }
}
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const range = (a: number[]) => `${median(a)?.toFixed(1)} (${Math.min(...a).toFixed(1)}-${Math.max(...a).toFixed(1)}, n=${a.length})`;

const work = mkdtempSync(join(tmpdir(), 'rig-')); const profile = join(work, 'profile'); const timing = join(work, 'timing.jsonl'); const wav = join(work, 'clip.wav');
writeFileSync(timing, '');
if (mode === 'cloud') writeFileSync(wav, readFileSync(process.env.CLIP!));
else {
  const rate = 16_000, n = rate * (SPEECH_MS + 5000) / 1000, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < rate * SPEECH_MS / 1000; i++) { const t = i / rate; b.writeInt16LE(Math.round(Math.sin(2 * Math.PI * (180 + 120 * t) * t) * 0.3 * 32767), 44 + i * 2); }
  writeFileSync(wav, b);
}
const local = Bun.serve({ port: 0, fetch: r => r.method === 'POST' ? Response.json({ text: TEXT }) : new Response(null) });
let served = 0;
const renderer = Bun.serve({ port: 0, fetch: r => (served++, new Response(Bun.file(join(appDir, 'out', 'renderer', new URL(r.url).pathname.slice(1) || 'index.html')))) });
// Five MCP servers with twenty tools each, as in PR 348's 246 KB case. Agent Mode stays off so nothing connects.
const doc = 'A realistic amount of documentation text for this parameter, as real servers send. ';
const servers = Array.from({ length: 5 }, (_, s) => ({ id: `server${s}`, displayName: `Server ${s}`, enabled: true, transport: { type: 'http', url: `https://s${s}.example.com/mcp`, redirect: 'error' }, toolPolicies: {},
  discoveredTools: Array.from({ length: 20 }, (_, t) => ({ name: `tool_${t}`, description: doc.repeat(3), inputSchema: { type: 'object', properties: Object.fromEntries(Array.from({ length: 10 }, (_, p) => [`param_${p}`, { type: 'string', description: doc, maxLength: 200 }])) } })) }));
await Bun.write(join(profile, 'shuddhalekhan-config.json'), JSON.stringify({
  onboarding: { status: 'complete' }, setupChecklistDismissed: true, recordingSounds: false, dictation: { mode: 'batch', formatter: null }, shortcutsMigrated: true,
  shortcuts: { dictation: { binding: { keyCode: 0x71, modifiers: [] }, activationMode: 'toggle' }, agent: { binding: { keyCode: null, modifiers: ['alt', 'win'] }, activationMode: 'push-to-talk' } },
  ...(mode === 'cloud' ? {} : { agent: { enabled: false, mcpServers: servers } }),
  transcription: mode === 'cloud' ? { activeProvider: 'openai', providers: { openai: { baseUrl: 'https://api.openai.com/v1', model: 'whisper-1' } } }
    : { activeProvider: 'local-whisper-cpp', providers: { localWhisperCpp: { endpoint: `http://127.0.0.1:${local.port}/inference` } } },
}));
await Bun.write(join(profile, 'shuddhalekhan-credentials.json'), JSON.stringify({ credentials: { 'openai-api-key': Buffer.from('sk-test').toString('base64') } }));
const marks = () => readFileSync(timing, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { event: string; ns: string });
const after = (event: string, ns: bigint) => () => marks().find(m => m.event === event && BigInt(m.ns) >= ns);

const target = Bun.spawn(['powershell', '-NoProfile', '-Sta', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dir, 'target.ps1')], { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' });
const lines: Record<string, any>[] = [];
void (async () => { let buf = ''; const d = new TextDecoder(); for await (const b of target.stdout) { buf += d.decode(b, { stream: true }); for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l.startsWith('{')) lines.push(JSON.parse(l)); else if (l) console.log('target:', l); } } })();
const tell = async (c: string, reply: (l: Record<string, any>) => unknown, t = 20_000) => { const seen = lines.length; target.stdin.write(c + '\n'); target.stdin.flush(); return until(() => lines.slice(seen).find(reply), `target ${c}`, t); };
const uploads = join(work, 'uploads.jsonl');
const electron: string = createRequire(join(appDir, 'package.json'))('electron');
await until(() => lines.find(l => l.ready), 'the target window', 60_000);
await tell('focus', l => 'focused' in l);
const typed = async () => (await tell('type 40', l => l.typed, 200_000)).typed as (number | null)[];
const none = mode === 'settings' ? await typed() : [];
const LINK_PORT = '47811';
const link = Bun.spawn(['node', join(import.meta.dir, 'link.mjs'), LINK_PORT, process.env.RIG_RTT!, process.env.RIG_MBPS!, process.env.LINK_MODE ?? 'normal', uploads], { stdout: 'inherit', stderr: 'inherit' });
const app = Bun.spawn([electron, ...(mode === 'cloud' ? ['-r', join(import.meta.dir, 'pre.cjs')] : []), appDir, '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}%noloop`], {
  cwd: appDir, stdout: Bun.file(join(work, 'app.log')), stderr: Bun.file(join(work, 'app.err')),
  env: { ...process.env, SHUDDHALEKHAN_PROFILE_DIR: profile, SHUDDHALEKHAN_TIMING_LOG: timing, ELECTRON_RENDERER_URL: `http://127.0.0.1:${renderer.port}/`, LINK_PORT, ELECTRON_ENABLE_LOGGING: '1' } });
let code = 0;
try {
  // Windows has no shortcuts-ready mark: the runtime window has loaded, then give the hook time to install.
  await until(() => served > 1, 'the app window', 90_000);
  await Bun.sleep(8000);
  const config = join(profile, 'shuddhalekhan-config.json');
  console.log(`RESULT ${label} settings file ${Bun.file(config).size} bytes`);
  if (mode === 'settings') {
    await tell('focus', l => 'focused' in l);
    const with_ = await typed();
    const ok = (a: (number | null)[]) => a.filter((x): x is number => x !== null);
    console.log(`RESULT ${label} key to text box ms: app off ${range(ok(none))} | app on ${range(ok(with_))} | lost ${with_.length - ok(with_).length}`);
  }
  const pill: number[] = [], ready: number[] = [], text: number[] = []; let clip = 0;
  for (let i = 0; i < CLIPS; i++) {
    const f = await tell('focus', l => 'focused' in l); if (!f.focused) console.log('target not in front');
    await tell('clear', l => l.text === '');
    await tell(`copy before ${i}`, l => l.copied);
    await Bun.sleep(700);
    const seen = lines.length; const press = BigInt((await tell('f2', l => l.f2)).f2);
    const cap = await until(after('capture-ready', press), `clip ${i} capture`);
    await Bun.sleep(SPEECH_MS);
    const release = BigInt((await tell('f2', l => l.f2)).f2);
    const seenText = await until(() => lines.slice(seen).find(l => l.text === TEXT), `clip ${i} text`, 40_000);
    await until(after('clipboard-restored', release), 'clipboard restore');
    const { clipboard } = await tell('clipboard', l => 'clipboard' in l); if (clipboard === `before ${i}`) clip++;
    const pillMark = marks().find(m => /pill/.test(m.event) && BigInt(m.ns) >= press);
    const d = (ns: string, from: bigint) => Number(BigInt(ns) - from) / 1e6;
    if (pillMark) pill.push(d(pillMark.ns, press)); ready.push(d(cap.ns, press)); text.push(d(seenText.ns, release));
  }
  console.log(`RESULT ${label} ${mode} hotkey->pill ${range(pill)} | ->mic ready ${range(ready)} | stop->text ${range(text)} | clipboard kept ${clip}/${CLIPS}`);
  if (existsSync(uploads)) {
    console.log(`RESULT ${label} uploads ${readFileSync(uploads, 'utf8').trim().replaceAll('\n', ' ')}`);
    const first = readdirSync(work).find(f => /^uploads\.jsonl\.1\./.test(f));
    if (first && process.env.DUMP) console.log(`FILE ${label}.${first.split('.').pop()} ${readFileSync(join(work, first)).toString('base64')}`);
  }
} catch (error) {
  code = 1; console.log(`RESULT ${label} FAILED ${error}`); console.log(readFileSync(timing, 'utf8').slice(-1500));
} finally {
  if (code) for (const f of ['app.log', 'app.err']) try { console.log(readFileSync(join(work, f), 'utf8').slice(-3000)); } catch { /* none */ }
  Bun.spawnSync(['taskkill', '/PID', String(app.pid), '/T', '/F']);
  target.kill(); link.kill();
}
process.exit(code);
