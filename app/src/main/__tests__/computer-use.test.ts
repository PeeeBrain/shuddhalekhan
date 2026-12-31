import { expect, it, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { latestCuaRelease } from '../cua-release';
import { createComputerUseInstaller, installComputerUseRelease } from '../computer-use';

it('chooses the newest complete stable Windows archive despite GitHub prerelease labels', async () => {
  const platform = process.platform;
  const fetch = spyOn(globalThis, 'fetch');
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const archive = (version: string) => `cua-driver-rs-${version}-windows-${process.arch === 'x64' ? 'x86_64' : 'arm64'}-binary.zip`;
    const candidates = ['1.9.0', '1.10.0', '1.11.0', '1.12.0', '1.13.0', '1.14.0-rc.1', '2.0.0-nightly.1'];
    fetch.mockImplementation(async (input: unknown) => {
      if (String(input).includes('api.github.com')) return Response.json((new URL(String(input)).searchParams.get('page') === '1'
        ? Array(10).fill('1.8.0') : candidates).map(version => ({
        tag_name: 'cua-driver-rs-v' + version, draft: version === '1.12.0', prerelease: true,
        assets: version === '1.11.0' ? [] : [{ name: archive(version), size: 1024 }],
      })));
      return new Response('a'.repeat(64) + '  ' + archive('1.10.0'));
    });
    const artifact = await latestCuaRelease(new AbortController().signal, new Set(['1.13.0']));
    expect(artifact.url).toEndWith('/cua-driver-rs-v1.10.0/' + archive('1.10.0'));
  } finally {
    Object.defineProperty(process, 'platform', { value: platform });
    fetch.mockRestore();
  }
});

const enabled = process.env.CUA_PROCESS_TESTS === '1';

const cases: { failure?: string; wrongDigest?: boolean; extraMember?: boolean }[] = [
  { failure: 'integrity check', wrongDigest: true },
  { extraMember: true },
];

for (const { failure, wrongDigest, extraMember } of cases) {
  it.skipIf(!enabled || process.platform !== 'linux')(failure ? `rejects a release that fails the ${failure} without promoting it` : 'promotes a verified release with only the driver', async () => {
    const temp = mkdtempSync(join(tmpdir(), 'computer-use-install-test-'));
    const fetch = spyOn(globalThis, 'fetch');
    try {
      const source = join(temp, 'source');
      mkdirSync(source);
      const names = ['cua-driver'];
      if (extraMember) names.push('unexpected');
      const version = '1.2.3';
      for (const name of names) writeFileSync(join(source, name), `#!/bin/sh\nprintf 'cua-driver ${version}'\n`);
      const archive = join(temp, 'fixture.tar.gz');
      execFileSync('tar', ['-czf', archive, '-C', source, ...names]);
      const bytes = readFileSync(archive);
      const destination = join(temp, 'installed');
      fetch.mockImplementation(async () => new Response(new Uint8Array(bytes)));
      const install = installComputerUseRelease(destination, {
        version, url: 'https://github.com/release.tar.gz',
        bytes: bytes.length,
        sha256: wrongDigest ? '0'.repeat(64) : createHash('sha256').update(bytes).digest('hex'),
      }, new AbortController().signal, () => undefined);
      if (failure) {
        await expect(install).rejects.toThrow(failure);
        expect(readdirSync(temp).sort()).toEqual(['fixture.tar.gz', 'source']);
      } else {
        await install;
        expect(readdirSync(temp).sort()).toEqual(['fixture.tar.gz', 'installed', 'source']);
        expect(readdirSync(destination).sort()).toEqual(['cua-driver']);
      }
    } finally {
      fetch.mockRestore();
      rmSync(temp, { recursive: true, force: true });
    }
  });
}

it.skipIf(!['linux', 'win32'].includes(process.platform) || !['x64', 'arm64'].includes(process.arch))(
  'cancels an incomplete download and returns to absent with no staged files',
  async () => {
    const temp = mkdtempSync(join(tmpdir(), 'computer-use-cancel-test-'));
    const fetch = spyOn(globalThis, 'fetch');
    let downloading: () => void = () => undefined;
    const reading = new Promise<void>(resolve => { downloading = resolve; });
    const installer = createComputerUseInstaller(temp, () => undefined);
    let bodyCancelled = false;
    try {
      fetch.mockImplementation(async (_: unknown, options?: RequestInit) => new Response(new ReadableStream({
        start(controller) {
          options?.signal?.addEventListener('abort', () => { bodyCancelled = true; controller.error(new Error('cancelled')); });
          downloading();
        },
        cancel() { bodyCancelled = true; },
      }, { highWaterMark: 0 })));
      expect(installer.status()).toEqual({ state: 'absent' });
      expect(fetch).not.toHaveBeenCalled();
      const install = installer.install();
      await reading;
      expect(installer.status().state).toBe('installing');
      await installer.cancelInstall();
      expect(await install).toEqual({ state: 'absent' });
      expect(bodyCancelled).toBe(true);
      expect(readdirSync(join(temp, 'computer-use'))).toEqual([]);
    } finally {
      await installer.cancelInstall();
      fetch.mockRestore();
      rmSync(temp, { recursive: true, force: true });
    }
  },
);

it.skipIf(!enabled || process.platform !== 'linux')('updates to upstream stable, skips withdrawn and preview builds, and keeps the verified version on failure', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'cua-update-'));
  const fetch = spyOn(globalThis, 'fetch');
  const installer = createComputerUseInstaller(temp, () => undefined);
  try {
    function publish(version: string, corrupt = false, withdrawn = '9.0.0') {
      const name = `cua-driver-rs-${version}-linux-${process.arch === 'x64' ? 'x86_64' : 'arm64'}-binary.tar.gz`;
      writeFileSync(join(temp, 'cua-driver'), `#!/bin/sh
[ "$CUA_DRIVER_RS_UPDATE_CHECK" = false ] && [ "$DO_NOT_TRACK" = 1 ] || exit 1
echo "cua-driver ${version}"`);
      const bytes = execFileSync('tar', ['-czf', '-', '-C', temp, 'cua-driver']);
      const sum = createHash('sha256').update(bytes).digest('hex');
      fetch.mockImplementation(async (input: unknown) => {
        const url = String(input);
        if (url.includes('withdrawn-versions')) return new Response('9.0.0 # withdrawn\n' + withdrawn);
        if (url.includes('api.github.com')) return Response.json(['8.0.0-rc.1', '9.0.0', '7.0.0', '1.0.0', version].map(v => ({
          tag_name: 'cua-driver-rs-v' + v, draft: v === '7.0.0', prerelease: true, assets: [{ name, size: bytes.length }],
        })));
        if (url.endsWith('/SHA256SUMS')) return new Response(`${corrupt ? '0'.repeat(64) : sum}  ${name}\n`);
        if (!url.endsWith('/' + name)) throw new Error('Unexpected release');
        return new Response(new Uint8Array(bytes));
      });
    }
    publish('1.2.0');
    expect(await installer.install()).toMatchObject({ state: 'installed', version: '1.2.0' });
    publish('1.10.0');
    const update = installer.update();
    expect(installer.executable()).toContain('cua-driver-v1.2.0');
    expect(await update).toMatchObject({ state: 'installed', version: '1.10.0' });
    publish('2.0.0', true);
    expect(await installer.update()).toMatchObject({ state: 'installed', version: '1.10.0', updateError: expect.stringContaining('integrity') });
    expect(createComputerUseInstaller(temp, () => undefined).executable()).toBe(installer.executable());
    publish('1.3.0', false, '1.10.0');
    expect(await installer.update()).toMatchObject({ state: 'installed', version: '1.3.0' });
    const stale = join(temp, 'computer-use', 'cua-driver-v1.1.0');
    mkdirSync(stale);
    writeFileSync(join(stale, 'cua-driver'), 'withdrawn', { mode: 0o700 });
    publish('2.0.0', true, '1.3.0\n1.1.0');
    expect(await installer.update()).toMatchObject({ state: 'failed', reason: expect.stringContaining('integrity') });
    expect(createComputerUseInstaller(temp, () => undefined).executable()).toBeUndefined();
    expect(await installer.uninstall(async () => undefined)).toEqual({ state: 'absent' });
  } finally {
    fetch.mockRestore();
    rmSync(temp, { recursive: true, force: true });
  }
});
