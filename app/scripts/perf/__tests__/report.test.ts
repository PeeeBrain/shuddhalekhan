import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Spawns the reporter as the Perf workflow does; the workflow sets this before it measures.
describe.skipIf(process.env.SHUDDHALEKHAN_PERF !== '1')('Perf check report', () => {
  const report = (runs: Record<string, Record<string, { value: number; unit: string; gate?: boolean }>>) => {
    const dir = mkdtempSync(join(tmpdir(), 'perf-report-'));
    for (const [file, metrics] of Object.entries(runs)) writeFileSync(join(dir, `${file}.json`), JSON.stringify({ metrics }));
    const result = Bun.spawnSync(['bun', join(import.meta.dir, '..', 'report.ts'), dir, join(dir, 'out.md')]);
    return { exitCode: result.exitCode, markdown: result.exitCode === 1 ? result.stderr.toString() : readFileSync(join(dir, 'out.md'), 'utf8') };
  };
  const agent = (bytes: number) => ({ 'Model request bytes per turn': { value: bytes, unit: 'bytes', gate: true } });
  const dictation = (ms: number) => ({ 'Stop to text in target (p50)': { value: ms, unit: 'ms' } });

  it('fails the PR when a connector grows what every Agent turn sends, but only flags slower Dictation', () => {
    const grown = report({
      'base-agent-1': agent(40_000), 'base-agent-2': agent(40_000), 'pr-agent-1': agent(44_000), 'pr-agent-2': agent(44_000),
      'base-dictation-1': dictation(250), 'pr-dictation-1': dictation(250),
    });
    expect(grown.exitCode).toBe(3);
    expect(grown.markdown).toContain('| Model request bytes per turn (gated) | 39.1 KiB | 43.0 KiB | +10.0% | ❌ |');

    const slower = report({
      'base-agent-1': agent(40_000), 'pr-agent-1': agent(40_500),
      'base-dictation-1': dictation(250), 'base-dictation-2': dictation(260), 'base-dictation-3': dictation(900),
      'pr-dictation-1': dictation(400),
    });
    expect(slower.exitCode).toBe(0);
    expect(slower.markdown).toContain('| Stop to text in target (p50) | 260.0 ms | 400.0 ms | +53.8% | ⚠️ |');
  });

  it('reports a layer main could not run, and fails the gate when that layer is gated', () => {
    const noDictationBase = report({ 'base-agent-1': agent(40_000), 'pr-agent-1': agent(40_000), 'pr-dictation-1': dictation(250) });
    expect(noDictationBase.exitCode).toBe(0);
    expect(noDictationBase.markdown).toContain('| Stop to text in target (p50) | — | 250.0 ms |  |  |');

    // A PR that changes the sidecar protocol must not pass its byte gate unmeasured.
    const noAgentBase = report({ 'pr-agent-1': agent(80_000), 'base-dictation-1': dictation(250), 'pr-dictation-1': dictation(250) });
    expect(noAgentBase.exitCode).toBe(3);
  });
});
