import { expect, it } from 'bun:test';
import { fileURLToPath } from 'node:url';

async function runFixture(name: string) {
  // Existing runtime tests mock SDK modules globally. A fresh process keeps
  // this contract test independent of test ordering and those mocks.
  const child = Bun.spawn([process.execPath, fileURLToPath(new URL(`./fixtures/${name}.ts`, import.meta.url))], {
    stdout: 'pipe', stderr: 'pipe',
  });
  const [exitCode, output, error] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  expect({ exitCode, error }).toEqual({ exitCode: 0, error: '' });
  return output;
}

it('preserves provider failures during cancellation races and terminates unexpected sidecar probe rejections', async () => {
  expect(await runFixture('provider-failure')).toContain('Provider failure contracts passed');
}, 20_000);

it('keeps replacement execution callbacks, approvals and reply history separate when the audit run id is reused', async () => {
  expect(await runFixture('execution-ownership')).toContain('Execution ownership contracts passed');
}, 20_000);

// The stand-in helper is a script with a shebang, which Windows cannot run.
it.skipIf(process.platform === 'win32')('offers the browser tools and asks once per site for a browser session that replies keep', async () => {
  expect(await runFixture('browser-use-session')).toContain('Browser Use session contracts passed');
}, 20_000);
