// Temporary: Agent Mode in the real app on Windows, for checking the 10x Win Hunt PRs.
//   bun agent.ts <app-dir> <out.json>
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [appArg, out] = process.argv.slice(2);
if (!appArg || !out) throw new Error('usage: dictation.ts <app-dir> <out.json>');
const appDir = resolve(appArg);
// Clip 1 is the process's first Dictation and is reported apart; eval/timing.ts needs ten of the rest for a median,
// so two may lose a mark.
const CLIPS = Number(process.env.CLIPS ?? 6);
const IDLE_SECONDS = 2;
const TEXT = 'Shuddhalekhan perf check.';
const SPEECH_MS = Number(process.env.SPEECH_MS);

const now = () => process.hrtime.bigint();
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

const transcriber = Bun.serve({
  port: 0,
  fetch: (request) => request.method === 'POST' ? Response.json({ text: TEXT }) : new Response(null),
});

const MEM = Number(process.env.MEM_MS);
const seenRequests: { at: bigint; stream: boolean; messages: number; users: string[] }[] = [];
let lastToken = 0n;
const sse = (delta: unknown, finish: string | null) => `data: ${JSON.stringify({ id: 'b', created: 1, model: 'stub', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const llm = Bun.serve({ port: 0, idleTimeout: 60, async fetch(request) {
  const body = await request.json() as { stream?: boolean; messages: { role: string; content: unknown }[] };
  seenRequests.push({ at: now(), stream: body.stream === true, messages: body.messages.length, users: body.messages.filter(m => m.role === 'assistant').map(m => JSON.stringify(m.content)) });
  if (!body.stream) {
    await Bun.sleep(MEM);
    return Response.json({ id: 'j', object: 'chat.completion', created: 1, model: 'stub', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ updates: process.env.CORRECT ? [seenRequests.filter(r => !r.stream).length > 1 ? { previous: JSON.stringify(body.messages).includes('lives in Pune.') ? 'The user lives in Pune.' : null, text: 'The user lives in Mumbai.' } : { previous: null, text: 'The user lives in Pune.' }] : [{ previous: null, text: 'The user is called Asha.' }] }) } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  }
  return new Response(new ReadableStream({ async start(c) {
    for (let i = 0; i < 20; i++) { c.enqueue(new TextEncoder().encode(sse({ content: `word${i} ` }, null))); await Bun.sleep(20); }
    c.enqueue(new TextEncoder().encode(sse({ content: 'endofanswer.' }, null) + sse({}, 'stop') + 'data: [DONE]\n\n')); lastToken = now(); c.close();
  } }), { headers: { 'content-type': 'text/event-stream' } });
} });

// An unpackaged app loads its windows from a renderer URL; serve the built renderer instead of a dev server.
let served = 0;
const renderer = Bun.serve({
  port: 0,
  fetch: (request) => (served++, new Response(Bun.file(join(appDir, 'out', 'renderer', new URL(request.url).pathname.slice(1) || 'index.html')))),
});

const work = mkdtempSync(join(tmpdir(), 'shuddhalekhan-perf-dictation-'));
const profile = join(work, 'profile');
const timingLog = join(work, 'timing.jsonl');
const wav = join(work, 'clip.wav');
writeFileSync(wav, readFileSync(process.env.CLIP!));
writeFileSync(timingLog, '');
await Bun.write(join(profile, 'shuddhalekhan-config.json'), JSON.stringify({
  onboarding: { status: 'complete' },
  setupChecklistDismissed: true,
  recordingSounds: false,
  dictation: { mode: 'batch', formatter: null },
  shortcutsMigrated: true,
  shortcuts: {
    dictation: { binding: { keyCode: 0x71, modifiers: [] }, activationMode: 'toggle' },
    agent: { binding: { keyCode: 0x72, modifiers: [] }, activationMode: 'toggle' },
  },
  transcription: { activeProvider: 'local-whisper-cpp', providers: { localWhisperCpp: { endpoint: `http://127.0.0.1:${transcriber.port}/inference` } } },
  agent: { enabled: true, memoryEnabled: true, mcpServers: [], provider: { kind: 'openai-compatible', baseUrl: `http://127.0.0.1:${llm.port}/v1`, model: 'stub', apiMode: 'chat-completions', auth: 'none', allowInsecureHttp: true } },
}));
await Bun.write(join(profile, 'shuddhalekhan-credentials.json'), JSON.stringify({ credentials: { 'openai-api-key': Buffer.from('sk-test').toString('base64') } }));
const marks = () => readFileSync(timingLog, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { event: string; ns: string });
const markAfter = (event: string, after: bigint) => () => marks().find((mark) => mark.event === event && BigInt(mark.ns) >= after);

const target = Bun.spawn(['powershell', '-NoProfile', '-Sta', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dir, 'target.ps1')], { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' });
const lines: Record<string, any>[] = [];
void (async () => { let buf = ''; const d = new TextDecoder(); for await (const b of target.stdout) { buf += d.decode(b, { stream: true }); for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l.startsWith('{')) lines.push(JSON.parse(l)); else if (l) console.log('target:', l); } } })();
const tell = async (c: string, reply: (l: Record<string, any>) => unknown, t = 20_000) => { const seen = lines.length; target.stdin.write(c + '\n'); target.stdin.flush(); return until(() => lines.slice(seen).find(reply), `target ${c}`, t); };

const electron: string = createRequire(join(appDir, 'package.json'))('electron');
const launched = now();
const app = Bun.spawn([electron, '-r', join(import.meta.dir, 'pre.cjs'), appDir, '--remote-debugging-port=9377',
  '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}%noloop`], {
  cwd: appDir, stdout: 'ignore', stderr: 'ignore',
  // A throwaway HOME keeps Chromium's own data and single-instance lock away from a running copy of the app.
  env: { ...process.env, SHUDDHALEKHAN_PROFILE_DIR: profile, SHUDDHALEKHAN_TIMING_LOG: timingLog,
    ELECTRON_RENDERER_URL: `http://127.0.0.1:${renderer.port}/` },
});

let failed = false;
try {
  await until(() => lines.find(l => l.ready), 'the target window', 60_000);
  await until(() => served > 1 || undefined, 'the app window', 90_000);
  await Bun.sleep(10_000);
  await tell('focus', l => 'focused' in l);

  const targets = await (await fetch('http://127.0.0.1:9377/json')).json() as { url: string; type: string; webSocketDebuggerUrl: string }[];
  const pages = targets.filter(t => t.type === 'page');
  const socks = await Promise.all(pages.map(async page => { const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise(r => { ws.onopen = r; }); return ws; }));
  let id = 0; const waiting = new Map<number, (v: any) => void>();
  for (const ws of socks) ws.onmessage = e => { const m = JSON.parse(String(e.data)); waiting.get(m.id)?.(m); waiting.delete(m.id); };
  const call = (ws: WebSocket, method: string, params: unknown = {}) => new Promise<any>(r => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const text = async () => (await Promise.all(socks.map(async ws => (await call(ws, 'Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true })).result?.result?.value ?? ''))).join('|');
  const when = async (test: (t: string) => boolean, what: string, timeout = 20_000) => { const end = performance.now() + timeout; for (;;) { const t = await text(); if (test(t)) return { at: now(), t }; if (performance.now() > end) throw new Error(`Timed out: ${what}; saw ${JSON.stringify(t)}`); await Bun.sleep(5); } };
  const speak = async () => { const p = BigInt((await tell('f3', l => l.f3)).f3); await until(markAfter('capture-ready', p), 'agent capture'); await Bun.sleep(1500); await tell('f3', l => l.f3); };
  const shot = async (name: string) => { for (const [i, ws] of socks.entries()) { const r = await call(ws, 'Page.captureScreenshot', { format: 'png' }); if (r.result?.data) writeFileSync(`${out}.${name}.${i}.png`, Buffer.from(r.result.data, 'base64')); } };
  const memory = () => { try { return readFileSync(join(profile, 'agent-memory.md'), 'utf8'); } catch { return ''; } };
  const result: Record<string, unknown> = { memMs: MEM };
  for (let i = 0; i < CLIPS; i++) {
    lastToken = 0n;
    await speak();
    const full = await when(t => t.includes('endofanswer') && lastToken > 0n, 'full answer');
    if (i === 0) await 0;
    if (process.env.PRESS_EARLY) {
      await Bun.sleep(300);
      const before = seenRequests.length;
      await speak();
      const next = await until(() => seenRequests.slice(before).find(r => r.stream), 'the next command', 20_000);
      result.secondCommand = { earlierAnswersSent: next.users.length };
      await when(t => /Dismiss/.test(t), 'second done');
      result.cardAfterSecond = (await text()).replace(/\s+/g, ' ').slice(0, 400);
      await shot('second');
      break;
    }
    const done = await when(t => t.includes('Dismiss'), 'done card');
    (result.fullToDoneMs ??= [] as number[]) && (result.fullToDoneMs as number[]).push(Math.round(ms(lastToken, done.at)));
    const saved = MEM < 9000 ? await until(() => memory().includes('Asha') ? now() : undefined, 'memory saved', 20_000).catch(() => 0n) : 0n;
    if (i === 0) { result.firstSavedMs = saved ? Math.round(ms(lastToken, saved)) : null; result.memoryFile = memory(); }
    await Bun.sleep(300);
    if (i === 0) result.card = (await text()).replace(/\s+/g, ' ').slice(0, 600);
  }
  result.requests = seenRequests.map(r => `${r.stream ? 'answer' : 'memory'}:${r.messages}`);
  await Bun.sleep(MEM < 9000 ? MEM * 2 + 500 : 0); result.memoryAtEnd = memory();
  writeFileSync(out, JSON.stringify(result, null, 1)); console.log(`RESULT ${process.env.LABEL} ${JSON.stringify(result)}`);
} catch (error) {
  failed = true; console.log(`RESULT ${process.env.LABEL} FAILED ${error}`);
  console.error(`App timing marks:\n${readFileSync(timingLog, 'utf8')}`);
} finally {
  Bun.spawnSync(['taskkill', '/PID', String(app.pid), '/T', '/F']);
  target.kill();
  transcriber.stop(true);
  llm.stop(true);
  renderer.stop(true);
}
process.exit(failed ? 1 : 0);
