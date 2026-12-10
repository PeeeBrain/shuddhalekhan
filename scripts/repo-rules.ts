// Repo rules oxlint cannot express. Runs first in the root `bun run lint`; each failure names the rule it broke.
import { existsSync, readFileSync } from 'node:fs';

const git = (...args: string[]) => {
  const result = Bun.spawnSync(['git', ...args]);
  if (!result.success) throw new Error(`git ${args.join(' ')} failed: ${result.stderr.toString()}`);
  return result.stdout.toString();
};
// Tracked files still on disk, so a local deletion does not crash the lint before it is staged.
const tracked = (...patterns: string[]) =>
  git('ls-files', '-z', '--', ...patterns.map((pattern) => `:(glob)${pattern}`)).split('\0').filter((file) => file && existsSync(file));
// Comments are prose, not code; `://` keeps URLs intact.
const code = (file: string) => readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1');
const failures: string[] = [];
const fail = (file: string, rule: string) => failures.push(`${file}: ${rule}`);

// Agent-facing knowledge is AGENTS.md plus checks like this one. Plans, audits and evidence go in the PR or an issue.
// DESIGN.md and PRODUCT.md are the inputs the impeccable design skill regenerates.
const docs = [
  /(^|\/)README\.md$/, /(^|\/)NOTICE\.md$/, /^(AGENTS|DESIGN|PRODUCT)\.md$/,
  /^app\/CHANGELOG\.md$/, /^app\/docs\/(releasing|local-model-inference|local-gpu-notices)\.md$/,
  /^\.(claude|agents)\/skills\//,
];
for (const file of tracked('**/*.md')) {
  if (!docs.some((allowed) => allowed.test(file))) fail(file, 'new docs are not allowed; put plans and evidence in the PR or an issue');
}

// Production code never grows hooks that exist only so a test can reach it.
for (const file of tracked(...['app', 'mobile', 'web'].flatMap((workspace) => [`${workspace}/src/**/*.ts`, `${workspace}/src/**/*.tsx`]), 'packages/shared/src/**/*.ts')) {
  if (/(__tests__|\/test)\//.test(file)) continue;
  const source = code(file);
  const exported = [
    ...source.matchAll(/export\s+(?:async\s+)?(?:const|let|function|class)\s+(\w+)/g),
    ...[...source.matchAll(/export\s*\{([^}]*)\}/g)].flatMap(([, list]) => [...list.matchAll(/(\w+)\s*(?:,|$)/g)]),
  ].map(([, name]) => name);
  for (const name of exported.filter((name) => /For(?:Tests?|Testing)$/.test(name))) fail(file, `exports test-only hook ${name}`);
}

// Release versions come only from vX.Y.Z tags; committed workspace manifests stay neutral.
for (const file of tracked('package.json', 'app/package.json', 'mobile/package.json', 'web/package.json', 'packages/*/package.json')) {
  // The index, not the working tree: release jobs stamp the tag version before running lint.
  const { version } = JSON.parse(git('show', `:${file}`));
  if (version !== '0.0.0-development') fail(file, `version must stay 0.0.0-development, not ${version}`);
}

// CI and release build with the same Bun the repo pins.
const { packageManager } = JSON.parse(readFileSync('package.json', 'utf8'));
for (const file of tracked('.github/workflows/*.yml')) {
  for (const [, pinned] of readFileSync(file, 'utf8').matchAll(/bun-version:\s*(\S+)/g)) {
    if (packageManager !== `bun@${pinned}`) fail(file, `bun-version ${pinned} must match packageManager ${packageManager}`);
  }
}

// Runtime surfaces sit over the user's work: nothing repaints forever, blurs what is under it, or loads a webfont.
for (const file of tracked(...['css', 'ts', 'tsx', 'html'].map((extension) => `app/src/renderer/**/*.${extension}`))) {
  if (file.includes('__tests__/')) continue;
  const source = code(file);
  if (/animation(?:-iteration-count)?\s*:[^;}]*(?<![\w-])infinite(?![\w-])|\b(?:iterations|repeat)\s*:\s*Infinity\b|animate-\[(?:[^\]]*_)?infinite(?:_[^\]]*)?\]|animate-(?:pulse|ping|bounce)\b|(?<!motion-safe:)animate-spin\b/.test(source)) {
    fail(file, 'no continuously repainting animation (only motion-safe:animate-spin while pending)');
  }
  if (/backdrop-blur(?!-none\b)|backdrop-filter(?!-none\b|\s*:\s*none\b)/.test(source)) fail(file, 'no backdrop blur on app surfaces');
  if (/@font-face|fonts\.(?:googleapis|gstatic)\.com/.test(source)) fail(file, 'no webfonts');
}

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
