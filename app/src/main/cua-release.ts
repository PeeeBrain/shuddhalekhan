import { z } from 'zod';
import { download } from './native-helper';

const repository = 'trycua/cua';
const pageSize = 10;
const releases = z.array(z.object({
  tag_name: z.string(), draft: z.boolean(),
  assets: z.array(z.object({ name: z.string(), size: z.number().int().nonnegative() })),
}));

async function readLimited(body: ReadableStream<Uint8Array>, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > limit) throw new Error('Computer Use release metadata is too large.');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString();
}

export async function withdrawnCuaVersions(signal: AbortSignal) {
  const withdrawals = await fetch(`https://raw.githubusercontent.com/${repository}/main/.github/release-state/cua-driver-rs-withdrawn-versions`, {
    signal, redirect: 'error',
  });
  if (!withdrawals.ok || !withdrawals.body) throw new Error('Could not check for withdrawn cua-driver versions.');
  return new Set((await readLimited(withdrawals.body, 64 * 1024)).split('\n').map(line => line.split('#')[0].trim()));
}

function archiveName(version: string) {
  const windows = process.platform === 'win32';
  const arch = process.arch === 'x64' ? 'x86_64' : 'arm64';
  return `cua-driver-rs-${version}-${windows ? 'windows' : 'linux'}-${arch}-binary.${windows ? 'zip' : 'tar.gz'}`;
}

export async function latestCuaRelease(signal: AbortSignal, withdrawn: Set<string>) {
  // This monorepo publishes several products. The repository's /latest can be a different product.
  let stable: z.infer<typeof releases>[number] | undefined;
  for (let page = 1; page <= 5; page++) {
    const response = await fetch(`https://api.github.com/repos/${repository}/releases?per_page=${pageSize}&page=${page}`, {
      signal, redirect: 'error', headers: { 'User-Agent': 'Shuddhalekhan' },
    });
    if (!response.ok || !response.body) throw new Error(`Computer Use update check failed (HTTP ${response.status}).`);
    const batch = releases.parse(JSON.parse(await readLimited(response.body, 16 * 1024 * 1024)));
    // Upstream's stable channel uses plain semver tags even when GitHub marks them prerelease.
    const candidate = batch.filter(r => !r.draft && !withdrawn.has(r.tag_name.slice('cua-driver-rs-v'.length))
      && /^cua-driver-rs-v\d+\.\d+\.\d+$/.test(r.tag_name))
      .sort((a, b) => b.tag_name.localeCompare(a.tag_name, 'en', { numeric: true }))
      .find(r => r.assets.some(asset => asset.name === archiveName(r.tag_name.slice('cua-driver-rs-v'.length))));
    if (candidate && (!stable || candidate.tag_name.localeCompare(stable.tag_name, 'en', { numeric: true }) > 0)) stable = candidate;
    if (batch.length < pageSize) break;
  }
  if (!stable) throw new Error('No stable cua-driver release found.');
  const version = stable.tag_name.slice('cua-driver-rs-v'.length);
  const name = archiveName(version);
  const bytes = stable.assets.find(asset => asset.name === name)?.size;
  if (!bytes || bytes > 256 * 1024 * 1024) throw new Error('Missing or oversized Computer Use release.');
  const base = `https://github.com/${repository}/releases/download/${stable.tag_name}/`;
  const sums = await readLimited(await download(new URL(base + 'SHA256SUMS'), signal, 'Computer Use'), 256 * 1024);
  const matches = sums.split(/\r?\n/).map(line => /^([a-f0-9]{64}) [ *](.+)$/.exec(line)).filter(match => match?.[2] === name);
  if (matches.length !== 1) throw new Error('Missing or ambiguous Computer Use checksum.');
  return { version, bytes, url: base + name, sha256: matches[0]![1] };
}
