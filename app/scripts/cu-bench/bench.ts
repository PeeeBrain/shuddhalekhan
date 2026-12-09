// cu-bench: Computer Use benchmark. Drives the real agent sidecar (src/agent/index.ts) against real desktop apps,
// with every Computer Use tool the product enables on Always allow (clipboard stays off, as shipped) and the product's step cap, then grades the end state (tasks.ts).
//
//   bun scripts/cu-bench/bench.ts login      # once: Sign in with ChatGPT for the bench; the session is reused by every worktree
//   bun scripts/cu-bench/bench.ts run [--task id,id] [--trials 3] [--label baseline] [--model slug] [--reasoning high]
//                                     [--timeout-min 20]
//   bun scripts/cu-bench/bench.ts run --suite web [--observation text|hybrid] [--disable browser_eval,...] [...]   # browser use, any OS
//   bun scripts/cu-bench/bench.ts run --resume .cache/cu-bench/<run>   # same settings; reruns provider-outage trials and missing ones only
//   bun scripts/cu-bench/bench.ts report .cache/cu-bench/<run>
//
// Provider: the installed app's Agent provider (~/.config/Shuddhalekhan), so the bench uses the same model and reasoning
// as the main installation unless --model/--reasoning say otherwise. A ChatGPT provider uses the bench's own Sign in
// with ChatGPT session in ~/.config/shuddhalekhan-cu-bench (plaintext, 0600, like ~/.codex/auth.json). It is separate
// from the app's encrypted session on purpose: refresh tokens rotate, and two holders of one would sign each other out.
// Other providers need their API key in the environment variable their settings name.
//
// The runs use your real desktop session (Linux/KDE for now): keep hands off while it runs, and run one bench at a
// time (a per-user abstract-socket lock enforces it), with KWrite, Dolphin and LibreOffice closed: a trial will not start
// while one has a window. After each trial, teardown kills the apps that trial started: the ones the bench opened and the
// ones the agent launched through agent-desktop. Anything else, running before or not, is never touched.
// Each run keeps under <run>/<task>.<trial>/:
// tools.jsonl (every desktop call and the exact result the model saw, for reading only), steps.json (assistant text per step),
// events.jsonl, sidecar.log and agent-audit.sqlite (token usage, desktop calls and error codes: the report counts from it).
//
// The web suite (web-tasks.ts) runs browser use alone, desktop tools off, against a local site on 127.0.0.1:47811, in the
// agent's own headless Chrome with a fresh profile per trial. It needs no task apps closed and runs on Linux and Windows.
import { spawn, spawnSync } from 'node:child_process';
import { Database } from 'bun:sqlite';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { installBrowserUse } from '../../src/main/browser-use';
import { ChatGptAuth } from '../../src/main/chatgpt-auth';
import { BROWSER_USE_TOOLS } from '../../src/shared/browser-use';
import { COMPUTER_USE_TOOLS, COMPUTER_USE_VERSION } from '../../src/shared/computer-use';
import { createContext, TASK_APPS, tasks, windows, WORK, type Task } from './tasks';
import { startWebFixture, webTasks, type WebTask } from './web-tasks';

const APP = resolve(import.meta.dir, '../..');
const STATE = join(homedir(), '.config', 'shuddhalekhan-cu-bench');
const PROFILE = process.env.CU_BENCH_APP_PROFILE
  || (process.platform === 'win32' ? join(process.env.APPDATA ?? homedir(), 'Shuddhalekhan') : join(homedir(), '.config', 'Shuddhalekhan'));
const HELPER = join(PROFILE, 'computer-use', `agent-desktop-v${COMPUTER_USE_VERSION}`, 'agent-desktop');
const CREDENTIALS = join(STATE, 'credentials.json');

function chatGpt() {
  mkdirSync(STATE, { recursive: true, mode: 0o700 });
  const load = (): Record<string, string> => existsSync(CREDENTIALS) ? JSON.parse(readFileSync(CREDENTIALS, 'utf8')) : {};
  const store = (records: Record<string, string>) => { writeFileSync(CREDENTIALS, JSON.stringify(records, null, 2), { mode: 0o600 }); chmodSync(CREDENTIALS, 0o600); };
  const vault = {
    read: (id: string) => load()[id] ?? null,
    save(id: string, value: string) { store({ ...load(), [id]: value }); return { available: true as const, exists: true }; },
    remove(id: string) { const records = load(); delete records[id]; store(records); return { available: true as const, exists: false }; },
  };
  return new ChatGptAuth({
    vault, fetch, now: Date.now,
    openBrowser: async url => {
      console.log(`Opening the ChatGPT sign-in page. If no browser opens, visit:\n${url}`);
      if (process.platform === 'win32') spawn('rundll32', ['url.dll,FileProtocolHandler', url], { stdio: 'ignore', detached: true }).unref();
      else spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref();
    },
    getHostId: () => load()['host-id'],
    setHostId: id => { vault.save('host-id', id); },
  });
}

/** A token that outlives the whole run: the sidecar keeps the one it was given until the run ends. */
async function accessToken(validForMs: number) {
  const records = existsSync(CREDENTIALS) ? JSON.parse(readFileSync(CREDENTIALS, 'utf8')) : {};
  const account = records['chatgpt-account'] && JSON.parse(records['chatgpt-account']);
  if (account?.tokens && account.tokens.expiresAt - Date.now() < validForMs) {
    account.tokens.expiresAt = 0; // ChatGptAuth refreshes a token this close to expiry
    writeFileSync(CREDENTIALS, JSON.stringify({ ...records, 'chatgpt-account': JSON.stringify(account) }, null, 2), { mode: 0o600 });
    chmodSync(CREDENTIALS, 0o600);
  }
  const token = await chatGpt().getAccessToken();
  const expiresAt = JSON.parse(JSON.parse(readFileSync(CREDENTIALS, 'utf8'))['chatgpt-account']).tokens.expiresAt;
  if (expiresAt - Date.now() < validForMs) console.warn(`ChatGPT token expires in ${Math.round((expiresAt - Date.now()) / 60_000)} min, before the run timeout.`);
  return token;
}

/** One bench at a time: runs share the desktop, the work folder and the refresh token, which rotates on use. */
function lock() {
  // A per-user Linux abstract socket as the lock: the kernel frees it however the bench dies, so no stale lock exists.
  // ponytail: no lock off Linux; on Windows run one bench at a time by hand.
  if (process.platform === 'linux') try { Bun.serve({ unix: `\0cu-bench-${process.getuid?.()}`, fetch: () => new Response('cu-bench') }).unref(); }
  catch { fail('Another cu-bench of yours is running.'); }
  // Ctrl-C or kill: stop the agent and close what this run opened before letting go of the lock.
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
    process.on(signal, () => {
      if (active?.sidecar) { try { process.kill(-active.sidecar, 'SIGKILL'); } catch { /* gone */ } }
      if (active) { teardown(active.before, active.owner); rmSync(active.owner, { recursive: true, force: true }); }
      process.exit(code);
    });
  }
}

/** The run in progress, for Ctrl-C and kill. */
let active: { before: Set<number>; owner: string; sidecar?: number } | null = null;

function appConfig(options: { model?: string; reasoning?: string; observation?: 'hybrid' | 'text'; disable?: string }) {
  const config = JSON.parse(readFileSync(join(PROFILE, 'shuddhalekhan-config.json'), 'utf8'));
  const provider = { ...config.agent.provider, ...(options.model ? { model: options.model } : {}), ...(options.reasoning ? { reasoning: options.reasoning } : {}) };
  config.agent = {
    ...config.agent, enabled: true, provider, mcpServers: [], memoryEnabled: false, customInstructions: '', plugins: [],
    computerUse: {
      enabled: true, tourCompleted: true,
      // Approvals are measured elsewhere: everything the product allows runs without asking. Clipboard keeps its product default (off).
      toolPolicies: Object.fromEntries(COMPUTER_USE_TOOLS.map(({ name, defaultPolicy }) => [name, defaultPolicy === 'disabled' ? 'disabled' : 'alwaysAllow'])),
    },
  };
  // The web suite: browser use alone, so every call and token is the browser's.
  if (options.observation) {
    config.agent.computerUse.enabled = false;
    // --disable takes tools away, to measure what one adds (browser_eval on long pages).
    const off = new Set(options.disable?.split(','));
    for (const name of off) if (!BROWSER_USE_TOOLS.some(tool => tool.name === name)) fail(`--disable: unknown browser tool ${name}`);
    config.agent.browserUse = { enabled: true, observation: options.observation, toolPolicies: Object.fromEntries(BROWSER_USE_TOOLS.map(({ name }) => [name, off.has(name) ? 'disabled' : 'alwaysAllow'])) };
  }
  return config;
}

type Outcome = { terminal: 'completed' | 'failed' | 'cancelled' | 'timeout' | 'crashed'; response: string; error?: string; toolSummary?: string[] };

/** One sidecar per run: no reply history, no shared helper state. */
function drive(options: { runDir: string; owner: string; config: unknown; apiKey?: string; instruction: string; timeoutMs: number;
  browserUse?: { executable: string; profileDirectory: string } }): Promise<Outcome> {
  const { runDir, owner, config, apiKey, instruction, timeoutMs, browserUse } = options;
  const agentRunId = crypto.randomUUID();
  const child = spawn('bun', [join(APP, 'src', 'agent', 'index.ts')], {
    cwd: APP, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
    // The sidecar makes agent-desktop's home in TMPDIR, and every app the agent launches inherits that path.
    env: { ...process.env, TMPDIR: owner, SHUDDHALEKHAN_AUDIT_DIR: runDir, SHUDDHALEKHAN_CU_TRACE: join(runDir, 'tools.jsonl') },
  });
  if (active) active.sidecar = child.pid;
  child.stderr.on('data', chunk => appendFileSync(join(runDir, 'sidecar.log'), chunk));
  const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`);

  return new Promise<Outcome>(resolveOutcome => {
    let settled = false;
    // An event is graded by when it arrived, not by whether the timer callback has run yet.
    const deadline = performance.now() + timeoutMs;
    const timer = setTimeout(() => {
      send({ type: 'agent:cancel', agentRunId });
      // A wedged sidecar may never answer the cancel.
      const escalate = setTimeout(() => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* already gone */ } }, 30_000);
      child.once('exit', () => clearTimeout(escalate));
    }, timeoutMs);
    const finish = (result: Outcome, at = performance.now()) => {
      if (settled) return;
      settled = true;
      // Past the deadline, any ending is a timeout: a completion that raced the cancel did not finish in time.
      const outcome: Outcome = at >= deadline ? { terminal: 'timeout', response: '' } : result;
      clearTimeout(timer);
      if (child.exitCode !== null || child.signalCode !== null) return resolveOutcome(outcome);
      child.stdin.end();
      // The sidecar kills its own process group on exit; this is the fallback.
      const kill = setTimeout(() => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* already gone */ } }, 10_000);
      child.once('exit', () => { clearTimeout(kill); resolveOutcome(outcome); });
    };
    child.once('exit', code => finish({ terminal: 'crashed', response: '', error: `sidecar exited with ${code}` }));
    child.once('error', error => { settled = true; clearTimeout(timer); resolveOutcome({ terminal: 'crashed', response: '', error: error.message }); });
    child.stdin.on('error', () => { /* the exit handler reports it */ });
    // Stamped before readline splits the chunk, so one line's slow write cannot make the next line late.
    let at = 0;
    child.stdout.on('data', () => { at = performance.now(); });
    createInterface({ input: child.stdout }).on('line', line => {
      let event: { type?: string; agentRunId?: string; [key: string]: unknown };
      try { event = JSON.parse(line); } catch { return; }
      if (event.type === 'agent:steps') { writeFileSync(join(runDir, 'steps.json'), JSON.stringify(event.steps, null, 2)); return; }
      appendFileSync(join(runDir, 'events.jsonl'), `${JSON.stringify({ t: Date.now(), ...event })}\n`);
      if (event.type === 'sidecar:ready') {
        send({ type: 'config:update', config, ...(apiKey ? { agentApiKey: apiKey } : {}), ...(browserUse ? { browserUse } : { computerUseExecutable: HELPER }) });
        // Logging and the config write take time too: never start a run once the deadline has passed.
        const start = `${JSON.stringify({ type: 'agent:start', agentRunId, transcript: instruction })}\n`;
        if (performance.now() >= deadline) return finish({ terminal: 'timeout', response: '' });
        child.stdin.write(start);
      } else if (event.type === 'approval:requested' && event.agentRunId === agentRunId) {
        // Past the deadline the cancel is coming; approving would only let the run act after time ran out.
        if (performance.now() < deadline) send({ type: 'approval:decision', agentRunId, approvalId: event.approvalId, decision: 'approved' });
      } else if (event.agentRunId === agentRunId && event.type === 'agent:completed') {
        finish({ terminal: 'completed', response: String(event.response), toolSummary: event.toolSummary as string[] }, at);
      } else if (event.agentRunId === agentRunId && event.type === 'agent:failed') {
        finish({ terminal: 'failed', response: '', error: String(event.error) }, at);
      } else if (event.agentRunId === agentRunId && event.type === 'agent:cancelled') {
        finish({ terminal: 'cancelled', response: '' }, at);
      }
    });
  });
}

const allPids = () => new Set(spawnSync('ps', ['-eo', 'pid='], { encoding: 'utf8' }).stdout.split('\n').filter(line => line.trim()).map(Number));

// Only this trial's apps carry its owner directory: as CU_BENCH_OWNER when the bench opened them, as agent-desktop's
// home when the agent launched them. Their children inherit it.
const owned = (pid: number, owner: string) => {
  try {
    return readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0')
      .some(entry => entry === `CU_BENCH_OWNER=${owner}` || entry.startsWith(`AGENT_DESKTOP_HOME=${owner}/`));
  } catch { return false; } // exited, or another user's
};

/** Kills apps this trial started, so runs don't pile up open apps. An app it cannot attribute to the trial is never touched. */
function teardown(before: Set<number>, owner: string) {
  for (const pid of allPids()) if (!before.has(pid) && owned(pid, owner)) { try { process.kill(pid, 'SIGKILL'); } catch { /* exited */ } }
}

function summarize(runDir: string) {
  const errors: Record<string, number> = {};
  const tokens = { input: 0, output: 0, cacheRead: 0 };
  let modelSteps = 0;
  let toolCalls = 0;
  const dbPath = join(runDir, 'agent-audit.sqlite');
  if (existsSync(dbPath)) {
    const db = new Database(dbPath, { readonly: true });
    try {
      // Every desktop call is audited with its error code, so the counts hold even if the trace could not be written.
      for (const { payload_json } of db.query<{ payload_json: string }, []>("SELECT payload_json FROM agent_audit_events WHERE event_type IN ('computer_use_tool_execute', 'browser_use_tool_execute')").all()) {
        const { errorCode } = JSON.parse(payload_json);
        toolCalls++;
        if (errorCode) errors[errorCode] = (errors[errorCode] ?? 0) + 1;
      }
      for (const { payload_json } of db.query<{ payload_json: string }, []>("SELECT payload_json FROM agent_audit_events WHERE event_type = 'provider_usage'").all()) {
        const usage = JSON.parse(payload_json);
        modelSteps++;
        tokens.input += usage.inputTokens ?? 0;
        tokens.output += usage.outputTokens ?? 0;
        tokens.cacheRead += usage.cacheReadTokens ?? 0;
      }
    } finally { db.close(); }
  }
  const steps: Array<{ tools: string[] }> = existsSync(join(runDir, 'steps.json')) ? JSON.parse(readFileSync(join(runDir, 'steps.json'), 'utf8')) : [];
  return { modelSteps: modelSteps || steps.length, toolCalls, errors, tokens };
}

/** A trial the provider never served (network down, endpoint refusing): it says nothing about the agent, so --resume reruns it. */
const outage = (row: { terminal: string; detail: string }) => row.terminal === 'failed' && /model provider could not complete/.test(row.detail);

/** --resume: keeps the run's graded trials, deletes the outage ones (their folders too, or the audit counts would mix) and returns what is done. */
function resume(dir: string) {
  const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
  const file = join(dir, 'results.jsonl');
  const rows: Row[] = (existsSync(file) ? readFileSync(file, 'utf8') : '').split('\n').filter(Boolean).map(line => JSON.parse(line));
  const kept = rows.filter(row => !outage(row));
  for (const row of rows) if (outage(row)) rmSync(join(dir, `${row.task}.${row.trial}`), { recursive: true, force: true });
  writeFileSync(file, kept.map(row => `${JSON.stringify(row)}\n`).join(''));
  console.log(`Resuming ${dir}: ${kept.length} trials kept, ${rows.length - kept.length} outage trials to rerun.`);
  const values = { suite: meta.suite ?? 'desktop', observation: meta.observation, disable: meta.disable, task: meta.tasks.join(','), trials: String(meta.trials),
    'timeout-min': String(meta.timeoutMs / 60_000), model: meta.provider.model, reasoning: meta.provider.reasoning, label: meta.label };
  return { dir, values, done: new Set(kept.map(row => `${row.task}#${row.trial}`)) };
}
type Resumed = ReturnType<typeof resume> | null;

async function run(given: Record<string, string | undefined>) {
  const resumed = given.resume ? resume(resolve(given.resume)) : null;
  const values = resumed ? resumed.values : given;
  // setTimeout holds at most 2^31 - 1 ms, about 35791 minutes.
  const whole = (flag: string, fallback: number, max: number) => {
    const value = values[flag] === undefined ? fallback : Number(values[flag]);
    return Number.isInteger(value) && value > 0 && value <= max ? value : fail(`--${flag} must be a whole number from 1 to ${max}`);
  };
  const trials = whole('trials', 3, 100);
  const timeoutMs = whole('timeout-min', 20, 35_000) * 60_000;
  if (values.suite === 'web') return runWeb(values, trials, timeoutMs, resumed);
  if (values.suite && values.suite !== 'desktop') fail('--suite is desktop or web');
  const ids = values.task?.split(',');
  if (ids && new Set(ids).size !== ids.length) fail('--task names a task twice');
  const selected = ids ? ids.map(id => tasks.find(task => task.id === id) ?? fail(`unknown task ${id}`))
    : tasks.filter(task => !task.blocked);
  for (const task of tasks) if (task.blocked && !selected.includes(task)) console.log(`skip ${task.id}: ${task.blocked}`);
  lock();
  if (!existsSync(HELPER)) fail(`agent-desktop ${COMPUTER_USE_VERSION} is not installed at ${HELPER}. Install Computer Use in the app's Settings first.`);
  const config = appConfig({ model: values.model, reasoning: values.reasoning });
  const provider = config.agent.provider;
  const status = provider.kind === 'chatgpt' ? chatGpt().getStatus() : null;
  if (status && (status.state !== 'signed-in' || !status.planUsage)) fail('Run `bun scripts/cu-bench/bench.ts login` first, and allow plan usage.');
  const auth = provider.kind === 'chatgpt' ? accessToken : null;

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const out = resumed?.dir ?? resolve(APP, '..', '.cache', 'cu-bench', `${stamp}-${values.label ?? 'run'}`);
  // Traces hold what the model read on screen: keep them private like the credentials.
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const commit = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: APP, encoding: 'utf8' }).stdout.trim();
  const dirty = spawnSync('git', ['status', '--porcelain'], { cwd: APP, encoding: 'utf8' }).stdout.trim() !== '';
  if (!resumed) writeFileSync(join(out, 'meta.json'), JSON.stringify({
    label: values.label, commit, dirty, provider: { kind: provider.kind, model: provider.model, reasoning: provider.reasoning },
    trials, timeoutMs, tasks: selected.map(task => task.id), platform: process.platform,
    session: process.env.XDG_SESSION_TYPE, desktop: process.env.XDG_CURRENT_DESKTOP, startedAt: new Date().toISOString(),
  }, null, 2));
  console.log(`cu-bench: ${selected.length} tasks x ${trials} trials, ${provider.model} (${provider.reasoning}), results in ${out}`);

  // Trials are the outer loop, so a stopped run still covers every task.
  for (let trial = 1; trial <= trials; trial++) {
    for (const task of selected) {
      if (resumed?.done.has(`${task.id}#${trial}`)) continue;
      const row = await runOne(task, trial, out, config, auth, timeoutMs);
      appendFileSync(join(out, 'results.jsonl'), `${JSON.stringify(row)}\n`);
      console.log(`${row.pass ? 'PASS' : 'FAIL'} ${task.id}#${trial} ${row.terminal} ${row.modelSteps} steps ${row.toolCalls} calls ${Math.round(row.ms / 1000)}s${row.pass ? '' : ` - ${row.detail}`}`);
      if (outage(row)) { report(out); fail(`Stopped: the model provider is unreachable. Fix the network, then: bun scripts/cu-bench/bench.ts run --resume ${out}`); }
    }
  }
  report(out);
}

async function runOne(task: Task, trial: number, out: string, config: ReturnType<typeof appConfig>, auth: typeof accessToken | null, timeoutMs: number) {
  const runDir = join(out, `${task.id}.${trial}`);
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  // Checked before the work folder is reset, so a refused trial leaves the previous trial's files alone.
  let open: string[] = [];
  try { open = windows(HELPER).filter(window => TASK_APPS.has(window.app_name)).map(window => window.app_name); }
  catch (error) { fail(`Cannot check for open task apps: ${error instanceof Error ? error.message : String(error)}`); }
  if (open.length) fail(`Close ${[...new Set(open)].join(', ')} first: a task could edit or save the wrong document.`);
  // Only ever delete a work folder this bench created: it carries the marker.
  const marker = join(WORK, '.cu-bench-owned');
  if (existsSync(WORK) && !existsSync(marker)) fail(`${WORK} exists and was not created by cu-bench; move it away first.`);
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });
  writeFileSync(marker, '');
  const owner = mkdtempSync(join(tmpdir(), 'cu-bench-'));
  const before = allPids();
  active = { before, owner };
  const ctx = createContext({ helper: HELPER, stateDir: STATE, owner });
  const startedAt = Date.now();
  let outcome: Outcome = { terminal: 'crashed', response: '' };
  let detail: true | string;
  try {
    await task.setup(ctx);
    const apiKey = auth ? await auth(timeoutMs + 5 * 60_000) : undefined;
    outcome = await drive({ runDir, owner, config, apiKey, instruction: task.instruction, timeoutMs });
    ctx.response = outcome.response;
    // Only a finished run is graded: a timed-out run that already saved its file did not complete the task.
    detail = outcome.terminal === 'completed' ? task.check(ctx) : `agent ${outcome.terminal}${outcome.error ? `: ${outcome.error}` : ''}`;
  } catch (error) {
    detail = `harness error: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    teardown(before, owner);
    rmSync(owner, { recursive: true, force: true });
    active = null;
  }
  // An unreadable audit log costs this run its counts, not its grade (graded from disk) or the rest of the bench.
  let usage: ReturnType<typeof summarize> = { modelSteps: 0, toolCalls: 0, errors: {}, tokens: { input: 0, output: 0, cacheRead: 0 } };
  try { usage = summarize(runDir); } catch (error) {
    console.warn(`${task.id}#${trial}: audit log unreadable, counts are zero: ${error instanceof Error ? error.message : String(error)}`);
  }
  return {
    task: task.id, trial, pass: detail === true, detail: detail === true ? '' : detail, terminal: outcome.terminal,
    ms: Date.now() - startedAt, response: outcome.response, toolSummary: outcome.toolSummary ?? [], ...usage,
  };
}

type Row = Awaited<ReturnType<typeof runOne>>;

async function runWeb(values: Record<string, string | undefined>, trials: number, timeoutMs: number, resumed: Resumed) {
  const observation = values.observation ?? 'text';
  if (observation !== 'hybrid' && observation !== 'text') fail('--observation is hybrid or text');
  const ids = values.task?.split(',');
  const selected = ids ? ids.map(id => webTasks.find(task => task.id === id) ?? fail(`unknown web task ${id}`)) : webTasks;
  lock();
  const executable = await installBrowserUse(STATE, AbortSignal.timeout(300_000)) ?? fail(`agent-browser has no release for ${process.platform}-${process.arch}.`);
  const config = appConfig({ model: values.model, reasoning: values.reasoning, observation, disable: values.disable });
  const provider = config.agent.provider;
  const status = provider.kind === 'chatgpt' ? chatGpt().getStatus() : null;
  if (status && (status.state !== 'signed-in' || !status.planUsage)) fail('Run `bun scripts/cu-bench/bench.ts login` first, and allow plan usage.');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const out = resumed?.dir ?? resolve(APP, '..', '.cache', 'cu-bench', `${stamp}-${values.label ?? `web-${observation}`}`);
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const commit = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: APP, encoding: 'utf8' }).stdout.trim();
  if (!resumed) writeFileSync(join(out, 'meta.json'), JSON.stringify({
    label: values.label, suite: 'web', observation, disable: values.disable, commit, provider: { kind: provider.kind, model: provider.model, reasoning: provider.reasoning },
    trials, timeoutMs, tasks: selected.map(task => task.id), platform: process.platform, startedAt: new Date().toISOString(),
  }, null, 2));
  console.log(`cu-bench web (${observation}): ${selected.length} tasks x ${trials} trials, ${provider.model} (${provider.reasoning}), results in ${out}`);
  const site = startWebFixture();
  try {
    for (let trial = 1; trial <= trials; trial++) {
      for (const task of selected) {
        if (resumed?.done.has(`${task.id}#${trial}`)) continue;
        const row = await runWebOne(task, trial, out, config, provider.kind === 'chatgpt', timeoutMs, executable, site);
        appendFileSync(join(out, 'results.jsonl'), `${JSON.stringify(row)}\n`);
        console.log(`${row.pass ? 'PASS' : 'FAIL'} ${task.id}#${trial} ${row.terminal} ${row.modelSteps} steps ${row.toolCalls} calls ${Math.round(row.ms / 1000)}s${row.pass ? '' : ` - ${row.detail}`}`);
        // A provider failure means the endpoint is unreachable: every later run would fail the same way.
        if (outage(row)) { report(out); fail(`Stopped: the model provider is unreachable. Fix the network, then: bun scripts/cu-bench/bench.ts run --resume ${out}`); }
      }
    }
  } finally { site.stop(); }
  report(out);
}

async function runWebOne(task: WebTask, trial: number, out: string, config: ReturnType<typeof appConfig>, chatgpt: boolean, timeoutMs: number,
  executable: string, site: ReturnType<typeof startWebFixture>): Promise<Row> {
  const runDir = join(out, `${task.id}.${trial}`);
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  // Fresh cookies and history every trial. Short: the browser helper's socket lives under TMPDIR.
  const owner = mkdtempSync(join(tmpdir(), 'cub-'));
  site.reset();
  const startedAt = Date.now();
  let outcome: Outcome = { terminal: 'crashed', response: '' };
  let detail: true | string;
  try {
    const apiKey = chatgpt ? await accessToken(timeoutMs + 5 * 60_000) : undefined;
    outcome = await drive({ runDir, owner, config, apiKey, instruction: task.instruction, timeoutMs, browserUse: { executable, profileDirectory: join(owner, 'profile') } });
    detail = outcome.terminal === 'completed' ? task.check(site.state, outcome.response) : `agent ${outcome.terminal}${outcome.error ? `: ${outcome.error}` : ''}`;
  } catch (error) {
    detail = `harness error: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    rmSync(owner, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
  let usage: ReturnType<typeof summarize> = { modelSteps: 0, toolCalls: 0, errors: {}, tokens: { input: 0, output: 0, cacheRead: 0 } };
  try { usage = summarize(runDir); } catch (error) {
    console.warn(`${task.id}#${trial}: audit log unreadable, counts are zero: ${error instanceof Error ? error.message : String(error)}`);
  }
  return {
    task: task.id, trial, pass: detail === true, detail: detail === true ? '' : detail, terminal: outcome.terminal,
    ms: Date.now() - startedAt, response: outcome.response, toolSummary: outcome.toolSummary ?? [], ...usage,
  };
}

function report(dir: string) {
  const results = join(dir, 'results.jsonl');
  const rows: Row[] = (existsSync(results) ? readFileSync(results, 'utf8') : '').split('\n').filter(Boolean).map(line => JSON.parse(line));
  const byTask = Map.groupBy(rows, row => row.task);
  const rates = [...byTask.values()].map(group => group.filter(row => row.pass).length / group.length);
  // A stopped run can leave tasks with different trial counts; pass^k and pass@k use the trials every selected task has.
  const selected: string[] = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')).tasks;
  const k = Math.min(...selected.map(id => byTask.get(id)?.length ?? 0));
  const firstK = [...byTask.values()].map(group => group.toSorted((a, b) => a.trial - b.trial).slice(0, k));
  const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  // 95% interval from resampling tasks, not trials: trials of one task are not independent.
  const boot = Array.from({ length: 2000 }, () => mean(rates.map(() => rates[Math.floor(Math.random() * rates.length)]))).sort((a, b) => a - b);
  const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
  const median = (values: number[]) => {
    const sorted = values.toSorted((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return !sorted.length ? 0 : sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  };
  const errors: Record<string, number> = {};
  for (const row of rows) for (const [code, count] of Object.entries(row.errors)) errors[code] = (errors[code] ?? 0) + count;

  const lines = [
    `# cu-bench ${dir}`,
    `${rows.length} runs, ${byTask.size} tasks. Success ${pct(mean(rates))} (95% CI ${pct(boot[50])}-${pct(boot[1949])}).`,
    k === 0 ? `pass^k: n/a, ${selected.filter(id => !byTask.has(id)).length} of ${selected.length} tasks never ran.` : `pass^${k} (all ${k} trials passed): ${pct(mean(firstK.map(group => group.every(row => row.pass) ? 1 : 0)))}. pass@${k} (at least one passed): ${pct(mean(firstK.map(group => group.some(row => row.pass) ? 1 : 0)))}.`,
    `Median model steps: passes ${median(rows.filter(row => row.pass).map(row => row.modelSteps))}, failures ${median(rows.filter(row => !row.pass).map(row => row.modelSteps))}.`,
    // The browser variant decision's cost: cached input billed at about a tenth of fresh input.
    `Median cost tokens per pass (cached input at 10%): ${Math.round(median(rows.filter(row => row.pass).map(row => row.tokens.input - 0.9 * row.tokens.cacheRead + row.tokens.output))).toLocaleString()}.`,
    `Tokens: ${rows.reduce((sum, row) => sum + row.tokens.input, 0).toLocaleString()} in (${rows.reduce((sum, row) => sum + row.tokens.cacheRead, 0).toLocaleString()} cached), ${rows.reduce((sum, row) => sum + row.tokens.output, 0).toLocaleString()} out.`,
    `Terminal states: ${JSON.stringify(Object.fromEntries([...Map.groupBy(rows, row => row.terminal)].map(([state, group]) => [state, group.length])))}`,
    `Tool errors: ${JSON.stringify(errors)}`,
    '',
    '| task | pass | median steps | median calls | median s | last failure |',
    '|---|---|---|---|---|---|',
    ...[...byTask].map(([id, group]) => `| ${id} | ${group.filter(row => row.pass).length}/${group.length} | ${median(group.map(row => row.modelSteps))} | ${median(group.map(row => row.toolCalls))} | ${Math.round(median(group.map(row => row.ms)) / 1000)} | ${(group.findLast(row => !row.pass)?.detail ?? '').replace(/\|/g, '/').slice(0, 120)} |`),
  ];
  writeFileSync(join(dir, 'report.md'), `${lines.join('\n')}\n`);
  console.log(lines.join('\n'));
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    task: { type: 'string' }, trials: { type: 'string' }, label: { type: 'string' }, model: { type: 'string' },
    reasoning: { type: 'string' }, 'timeout-min': { type: 'string' }, suite: { type: 'string' }, observation: { type: 'string' }, resume: { type: 'string' }, disable: { type: 'string' },
  },
});
const [command, target] = positionals;
if (command === 'login') {
  lock();
  const status = await chatGpt().signIn();
  console.log(status.state === 'signed-in' ? `Signed in as ${status.email}${status.planUsage ? '' : ' (plan usage NOT allowed: sign in again and allow it)'}` : 'Not signed in.');
  process.exit(0);
} else if (command === 'run') {
  await run(values);
} else if (command === 'report' && target) {
  report(resolve(target));
} else {
  fail('Usage: bun scripts/cu-bench/bench.ts login | run [options] | report <dir>');
}
