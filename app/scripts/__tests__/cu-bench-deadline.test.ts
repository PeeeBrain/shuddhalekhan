// cu-bench grades a trial by when the sidecar's answer arrived, and sends nothing that would act after the deadline.
// Runs the real CLI against a fake sidecar (a `bun` on PATH) and a fake agent-desktop, with HOME and the app profile in a
// temp folder. A preload runs the bench's clock 100x fast, so the one-minute minimum timeout is 600 ms of real time; the
// fake sidecar makes one of the bench's own file writes slow (a named pipe read after a second) to carry it past the deadline.
// Spawns processes, so it runs only with SHUDDHALEKHAN_TEST_CU_BENCH=1 (Linux).
import { expect, it } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { COMPUTER_USE_VERSION } from '../../src/shared/computer-use';

const enabled = process.env.SHUDDHALEKHAN_TEST_CU_BENCH === '1' && process.platform === 'linux';
const BENCH = resolve(import.meta.dir, '../cu-bench/bench.ts');
const RESULTS = resolve(import.meta.dir, '../../../.cache/cu-bench');

const fakeSidecar = `#!${process.execPath}
import { appendFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
const scenario = process.env.CU_BENCH_FAKE;
const runDir = process.env.SHUDDHALEKHAN_AUDIT_DIR;
const readers = [];
// The bench starts this sidecar in its own process group; the test reaps that group whatever happens.
writeFileSync(process.env.CU_BENCH_FAKE_PID, String(process.pid));
const emit = event => process.stdout.write(JSON.stringify(event) + '\\n');
// The bench's next write to this file blocks until the reader opens it, a second from now; the reader then puts the
// written text back as a plain file for the bench's later writes and reads.
const slow = name => {
  const path = join(runDir, name);
  rmSync(path, { force: true });
  spawnSync('mkfifo', [path]);
  const reader = spawn('sh', ['-c', 'sleep 1; cat "$0" > "$0.tmp" && mv "$0.tmp" "$0"', path], { stdio: 'ignore' });
  readers.push(new Promise(done => reader.once('exit', done)));
};
if (scenario === 'ready') slow('events.jsonl');
emit({ type: 'sidecar:ready' });
createInterface({ input: process.stdin }).on('line', line => {
  appendFileSync(process.env.CU_BENCH_FAKE_LOG, line + '\\n');
  const message = JSON.parse(line);
  if (message.type !== 'agent:start') return;
  const { agentRunId } = message;
  if (scenario === 'chunk') {
    slow('steps.json');
    process.stdout.write(JSON.stringify({ type: 'agent:steps', steps: [] }) + '\\n' + JSON.stringify({ type: 'agent:completed', agentRunId, response: 'done' }) + '\\n');
  } else if (scenario === 'approval') {
    slow('events.jsonl');
    emit({ type: 'approval:requested', agentRunId, approvalId: 'a1' });
    // Once the bench has logged the request (and so decided on it), end the run the way the sidecar does on cancel.
    Promise.all(readers).then(() => setTimeout(() => emit({ type: 'agent:cancelled', agentRunId }), 200));
  }
}).on('close', () => Promise.all(readers).then(() => process.exit(0)));
`;

async function trial(scenario: 'chunk' | 'ready' | 'approval') {
  const root = mkdtempSync(join(tmpdir(), 'cu-bench-test-'));
  const bin = join(root, 'bin');
  const profile = join(root, 'profile');
  const helper = join(profile, 'computer-use', `agent-desktop-v${COMPUTER_USE_VERSION}`, 'agent-desktop');
  const log = join(root, 'received.jsonl');
  mkdirSync(bin);
  mkdirSync(dirname(helper), { recursive: true });
  writeFileSync(join(bin, 'bun'), fakeSidecar, { mode: 0o700 });
  writeFileSync(helper, '#!/bin/sh\necho \'{"data":[]}\'\n', { mode: 0o700 });
  writeFileSync(join(profile, 'shuddhalekhan-config.json'), JSON.stringify({ agent: { provider: { kind: 'openai-compatible', model: 'fake', reasoning: 'low' } } }));
  // The fast clock, and a lock of its own: the bench's per-user lock is named by uid, and this run must neither wait
  // on nor block a real bench of the same user.
  writeFileSync(join(root, 'clock.ts'), `const real = performance.now.bind(performance); const t0 = real(); performance.now = () => t0 + (real() - t0) * 100;
process.getuid = () => ${JSON.stringify(randomUUID())};
`);
  writeFileSync(log, '');
  const label = `test-${scenario}-${randomUUID()}`;
  const pidFile = join(root, 'sidecar.pid');
  const child = spawn(process.execPath, ['--preload', join(root, 'clock.ts'), BENCH, 'run', '--task', 'kwrite-launch', '--trials', '1', '--timeout-min', '1', '--label', label], {
    env: { ...process.env, HOME: join(root, 'home'), CU_BENCH_APP_PROFILE: profile, PATH: `${bin}:${process.env.PATH}`, CU_BENCH_FAKE: scenario, CU_BENCH_FAKE_LOG: log, CU_BENCH_FAKE_PID: pidFile, TMPDIR: root },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  // A bench stuck on a pipe ignores SIGTERM; never leave one behind.
  const stuck = setTimeout(() => child.kill('SIGKILL'), 20_000);
  const code = await new Promise(done => child.once('exit', done));
  clearTimeout(stuck);
  // Only this run's folder: the bench names it <timestamp>-<label>, and the label is unique.
  const out = (existsSync(RESULTS) ? readdirSync(RESULTS) : []).filter(name => name.endsWith(`-${label}`)).map(name => join(RESULTS, name));
  // Never read a pipe the fake left behind: with no writer, the read would block forever.
  const lines = (path: string) => existsSync(path) && statSync(path).isFile() ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  try {
    expect({ code, runs: out.length, output: code === 0 ? '' : output }).toEqual({ code: 0, runs: 1, output: '' });
    const [{ terminal }] = lines(join(out[0], 'results.jsonl'));
    return {
      terminal,
      received: lines(log).map(message => message.type as string),
      logged: lines(join(out[0], 'kwrite-launch.1', 'events.jsonl')).map(event => event.type as string),
    };
  } finally {
    // A pid file caught mid-write reads as 0, and -0 would signal this runner's own group.
    const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0;
    if (Number.isInteger(pid) && pid > 0) { try { process.kill(-pid, 'SIGKILL'); } catch { /* already exited */ } }
    for (const dir of out) rmSync(dir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
}

it.skipIf(!enabled)('keeps an on-time completion that shares its stdout chunk with a slow steps write', async () => {
  expect((await trial('chunk')).terminal).toBe('completed');
}, 30_000);

it.skipIf(!enabled)('never starts a trial whose ready line is logged past the deadline', async () => {
  const { terminal, received } = await trial('ready');
  expect({ terminal, started: received.includes('agent:start') }).toEqual({ terminal: 'timeout', started: false });
}, 30_000);

it.skipIf(!enabled)('leaves an approval that is logged past the deadline unanswered, and grades the run a timeout', async () => {
  // The pipe replaced the events log after the ready line, so the log holds what came after it.
  const { terminal, received, logged } = await trial('approval');
  expect({ terminal, logged, answered: received.includes('approval:decision') })
    .toEqual({ terminal: 'timeout', logged: ['approval:requested', 'agent:cancelled'], answered: false });
}, 30_000);
