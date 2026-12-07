// Bundle budget: the JS each process loads before it can work (pill and Settings renderer, preload, main,
// agent sidecar, local STT utility, iOS Hermes bundle). The Bundle budget workflow builds main and the PR,
// runs `measure` on each tree, then `compare` fails the PR when any shipped file grows past the budget.
//   bun scripts/bundle-budget.ts measure <repo-root>            -> JSON { "app/out/...": bytes }
//   bun scripts/bundle-budget.ts compare <base.json> <pr.json>  -> Markdown table; exit 1 when over budget
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const OUTPUTS = ['app/out', 'mobile/dist'];
// A file may grow by 2% of its size on main, and never trips the budget for less than 10 KiB.
const GROWTH_RATIO = 0.02;
const GROWTH_FLOOR = 10 * 1024;

const [command, ...args] = process.argv.slice(2);

if (command === 'measure' && args.length === 1) {
  const root = args[0];
  const sizes: Record<string, number> = {};
  for (const output of OUTPUTS) {
    for (const entry of readdirSync(join(root, output), { recursive: true, encoding: 'utf8' })) {
      const file = join(root, output, entry);
      if (entry.endsWith('.map') || !statSync(file).isFile()) continue;
      // Vite (8 char) and Expo (32 hex) content hashes change every build; sizes compare by the name without them.
      const name = relative(root, file).replaceAll('\\', '/').replace(/-(?:[A-Za-z0-9_-]{8}|[0-9a-f]{32})(?=\.\w+$)/, '');
      sizes[name] = (sizes[name] ?? 0) + statSync(file).size;
    }
  }
  console.log(JSON.stringify(Object.fromEntries(Object.entries(sizes).sort(([a], [b]) => a.localeCompare(b))), null, 2));
} else if (command === 'compare' && args.length === 2) {
  const [base, pr] = args.map((path) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, number>);
  const kib = (bytes: number) => `${(bytes / 1024).toFixed(1)} KiB`;
  const signed = (bytes: number) => `${bytes >= 0 ? '+' : ''}${kib(bytes)}`;
  const rows: string[] = [];
  let over = 0;
  for (const name of [...new Set([...Object.keys(base), ...Object.keys(pr)])].sort()) {
    const before = base[name] ?? 0;
    const after = pr[name] ?? 0;
    const growth = after - before;
    const failed = growth > Math.max(GROWTH_FLOOR, before * GROWTH_RATIO);
    if (failed) over++;
    const percent = before ? ` (${growth >= 0 ? '+' : ''}${((growth / before) * 100).toFixed(1)}%)` : '';
    rows.push(`| \`${name}\` | ${kib(before)} | ${kib(after)} | ${signed(growth)}${percent}${failed ? ' ❌' : ''} |`);
  }
  const total = (sizes: Record<string, number>) => Object.values(sizes).reduce((sum, bytes) => sum + bytes, 0);
  console.log([
    '### Bundle budget',
    '',
    over
      ? `❌ ${over} file(s) grew more than 2% (minimum 10 KiB) over main.`
      : '✅ No shipped file grew more than 2% (minimum 10 KiB) over main.',
    '',
    '| File | main | PR | Change |',
    '| --- | ---: | ---: | ---: |',
    ...rows,
    `| **Total** | ${kib(total(base))} | ${kib(total(pr))} | ${signed(total(pr) - total(base))} |`,
  ].join('\n'));
  process.exit(over ? 1 : 0);
} else {
  console.error('usage: bundle-budget.ts measure <repo-root> | compare <base.json> <pr.json>');
  process.exit(2);
}
