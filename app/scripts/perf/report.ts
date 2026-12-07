// Compares the Perf check's base and PR runs and writes the Markdown the workflow posts on the PR.
//   bun scripts/perf/report.ts <results-dir> <out.md>
// <results-dir> holds `{base,pr}-{layer}-{round}.json` from agent.ts and dictation.ts. Each metric is the median of
// its rounds. Gated metrics (bytes and counts, which do not vary between runs) fail the check when the PR grows them
// past GATE_TOLERANCE, or when main could not run their layer at all, since an incompatible PR must not pass
// unmeasured. Everything else is reported, and flagged when it is WARN_TOLERANCE worse.
// Exits 3 for a gated failure so the workflow can tell it from a crash.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const GATE_TOLERANCE = 0.05;
const WARN_TOLERANCE = 0.1;
// Below these, a reported (not gated) figure moved by noise.
const FLOOR: Record<string, number> = { bytes: 1024, ms: 5, MB: 10, '%': 0.5 };
const LAYERS = { agent: 'Agent Mode and MCP', dictation: 'Dictation (Linux X11)' };
const GATE_FAILED = 3;

type Metric = { value: number | null; unit: string; gate?: boolean };
type Run = { layer: keyof typeof LAYERS; metrics: Record<string, Metric> };

const [dir, out] = process.argv.slice(2);
if (!dir || !out) throw new Error('usage: report.ts <results-dir> <out.md>');

const runs = (side: 'base' | 'pr', layer: string): Run[] => readdirSync(dir)
  .filter((file) => file.startsWith(`${side}-${layer}-`) && file.endsWith('.json'))
  .map((file) => JSON.parse(readFileSync(join(dir, file), 'utf8')));

const median = (values: number[]) => {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const aggregate = (side: Run[], name: string) => {
  const values = side.map((run) => run.metrics[name]?.value).filter((value) => typeof value === 'number');
  return values.length ? median(values) : null;
};
const format = (value: number | null, unit: string) => value === null ? '—'
  : unit === 'bytes' ? `${(value / 1024).toFixed(1)} KiB`
  : unit === 'count' ? String(Math.round(value))
  : `${value.toFixed(unit === '%' ? 2 : 1)} ${unit}`;

const lines = ['<!-- shuddhalekhan-perf -->', '## Perf check', ''];
let failed = 0;
for (const [layer, title] of Object.entries(LAYERS)) {
  const [base, pr] = [runs('base', layer), runs('pr', layer)];
  if (!pr.length) throw new Error(`No PR results for the ${layer} layer.`);
  lines.push(`### ${title}`, '');
  const gated = Object.values(pr[0].metrics).some((metric) => metric.gate);
  if (!base.length && gated) failed++;
  if (!base.length) lines.push(`> main could not run this layer, so these numbers are not compared${gated ? ' and the gate fails' : ''}.`, '');
  lines.push('| Metric | Base | PR | Change | |', '|---|---:|---:|---:|---|');
  for (const [name, { unit, gate }] of Object.entries(pr[0].metrics)) {
    const [before, after] = [aggregate(base, name), aggregate(pr, name)];
    const growth = before !== null && after !== null ? after - before : null;
    const worse = growth !== null && growth > (gate ? before! * GATE_TOLERANCE : Math.max(before! * WARN_TOLERANCE, FLOOR[unit] ?? 0));
    if (worse && gate) failed++;
    const change = growth === null || before === 0 ? '' : `${growth >= 0 ? '+' : ''}${((growth / before!) * 100).toFixed(1)}%`;
    const verdict = worse ? (gate ? '❌' : '⚠️') : '';
    lines.push(`| ${name}${gate ? ' (gated)' : ''} | ${format(before, unit)} | ${format(after, unit)} | ${change} | ${verdict} |`);
  }
  lines.push('');
}
lines.push(failed
  ? `**The gate failed.** Find the change that grew a gated metric or broke main's run, or ask Partha for the \`perf-regression-accepted\` label and re-run the Perf job.`
  : `Gated metrics (bytes and counts) fail the check when they grow more than ${GATE_TOLERANCE * 100}%. ⚠️ marks a time, CPU or memory figure more than ${WARN_TOLERANCE * 100}% worse; those are reported only.`,
'', 'Stub servers answer at once (model, MCP, transcription), so times are the app\'s own overhead, not provider latency. Dictation runs on Xvfb with Chromium\'s fake microphone.');
writeFileSync(out, `${lines.join('\n')}\n`);
process.exit(failed ? GATE_FAILED : 0);
