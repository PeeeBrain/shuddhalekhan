// Repo rules oxlint cannot express. Runs first in the root `bun run lint`; each failure names the rule it broke.
import { readFileSync } from 'node:fs';

const tracked = (...patterns: string[]) =>
  Bun.spawnSync(['git', 'ls-files', '--', ...patterns]).stdout.toString().split('\n').filter(Boolean);
const failures: string[] = [];
const fail = (file: string, rule: string) => failures.push(`${file}: ${rule}`);

// Agent-facing knowledge is AGENTS.md plus checks like this one. Plans, audits and evidence go in the PR or an issue.
const docs = [
  /(^|\/)README\.md$/, /(^|\/)NOTICE\.md$/, /^AGENTS\.md$/,
  /^app\/CHANGELOG\.md$/, /^app\/docs\/(releasing|local-model-inference|local-gpu-notices)\.md$/,
  /^\.(claude|agents)\/skills\//,
];
for (const file of tracked('*.md')) {
  if (!docs.some((allowed) => allowed.test(file))) fail(file, 'new docs are not allowed; put plans and evidence in the PR or an issue');
}

// Production code never grows hooks that exist only so a test can reach it.
for (const file of tracked('app/src/*.ts', 'app/src/*.tsx', 'mobile/src/*.ts', 'mobile/src/*.tsx', 'packages/shared/src/*.ts')) {
  if (/(__tests__|\/test)\//.test(file)) continue;
  const source = readFileSync(file, 'utf8');
  const exported = [
    ...source.matchAll(/export\s+(?:async\s+)?(?:const|let|function|class)\s+(\w+)/g),
    ...[...source.matchAll(/export\s*\{([^}]*)\}/g)].flatMap(([, list]) => [...list.matchAll(/(\w+)\s*(?:,|$)/g)]),
  ].map(([, name]) => name);
  for (const name of exported.filter((name) => /For(?:Tests?|Testing)$/.test(name))) fail(file, `exports test-only hook ${name}`);
}

// Release versions come only from vX.Y.Z tags; committed manifests stay neutral.
for (const file of tracked('package.json', '*/package.json', 'packages/*/package.json')) {
  // The index, not the working tree: release jobs stamp the tag version before running lint.
  const { version } = JSON.parse(Bun.spawnSync(['git', 'show', `:${file}`]).stdout.toString());
  if (version !== '0.0.0-development') fail(file, `version must stay 0.0.0-development, not ${version}`);
}

// Runtime surfaces sit over the user's work: nothing repaints forever, blurs what is under it, or loads a webfont.
for (const file of tracked('app/src/renderer/*.css', 'app/src/renderer/*.tsx')) {
  if (file.includes('__tests__/')) continue;
  const source = readFileSync(file, 'utf8');
  if (/\binfinite\b|animate-(pulse|ping|bounce)\b|(?<!motion-safe:)animate-spin\b/.test(source)) fail(file, 'no continuously repainting animation (only motion-safe:animate-spin while pending)');
  if (/backdrop-(blur|filter)/.test(source)) fail(file, 'no backdrop blur on app surfaces');
  if (/@font-face|fonts\.googleapis/.test(source)) fail(file, 'no webfonts');
}

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
