import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findChrome } from '../../main/browser-use';
import { createBrowserUseRun } from '../browser-use';

// Sites (Skyscanner, IndiGo) block the agent browser, and the user's own CAPTCHA attempt after taking over, when it
// announces itself as automated or headless, or claims Chrome without Chrome's client hints. Spawns real Chrome: set SHUDDHALEKHAN_AGENT_BROWSER to the helper binary.
const executable = process.env.SHUDDHALEKHAN_AGENT_BROWSER;
describe.skipIf(!executable)('agent browser on a live Chrome', () => {
  it('does not tell sites it is automated or headless', async () => {
    const server = createServer((request, response) => response.end(`<p id="ua">${request.headers['user-agent']}</p><p id="hints">${request.headers['sec-ch-ua']}</p>`));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const profileDirectory = mkdtempSync(join(tmpdir(), 'sl-ab-test-'));
    const run = createBrowserUseRun({
      executable: executable!, profileDirectory, chromeExecutable: findChrome()!, signal: new AbortController().signal,
      approveSite: async () => ({ approved: true }), onLive() {}, onToolStarted() {}, onToolFinished() {},
    });
    const call = (name: string, input: unknown) => run.tools[`native-browser__${name}`]!.execute!(input, { abortSignal: undefined } as never) as Promise<string>;
    try {
      await call('browser_open', { url: `http://127.0.0.1:${port}/` });
      const seen = await call('browser_eval', { script: 'JSON.stringify({ header: document.getElementById("ua").textContent, hints: document.getElementById("hints").textContent, ua: navigator.userAgent, webdriver: navigator.webdriver })' });
      const { header, hints, ua, webdriver } = JSON.parse(JSON.parse(seen));
      for (const agent of [header, ua]) expect(agent).toMatch(/ Chrome\/\d+\.0\.0\.0 /);
      expect(hints).toContain('Google Chrome');
      expect(webdriver).toBe(false);
    } finally {
      await run.close();
      server.close();
      rmSync(profileDirectory, { recursive: true, force: true });
    }
  }, 60_000);

  // Between calls the model is thinking or the answer is on screen; a shown page keeps painting its ads and animations.
  it('shows the page for each call and hides it between calls', async () => {
    let wentHidden!: () => void;
    const hidden = new Promise<void>(resolve => { wentHidden = resolve; });
    const server = createServer((request, response) => {
      if (request.url === '/hidden') wentHidden();
      response.end('<script>window.seen = [document.visibilityState]; document.addEventListener("visibilitychange", () => { seen.push(document.visibilityState); if (document.hidden) fetch("/hidden"); });</script>');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const profileDirectory = mkdtempSync(join(tmpdir(), 'sl-ab-test-'));
    const run = createBrowserUseRun({
      executable: executable!, profileDirectory, chromeExecutable: findChrome()!, signal: new AbortController().signal,
      approveSite: async () => ({ approved: true }), onLive() {}, onToolStarted() {}, onToolFinished() {},
    });
    const call = (name: string, input: unknown) => run.tools[`native-browser__${name}`]!.execute!(input, { abortSignal: undefined } as never) as Promise<string>;
    try {
      await call('browser_open', { url: `http://127.0.0.1:${port}/` });
      // Hidden on its own after the call, not by the next one.
      await Promise.race([hidden, new Promise((_, reject) => setTimeout(() => reject(new Error('The page never went hidden.')), 10_000))]);
      expect(JSON.parse(JSON.parse(await call('browser_eval', { script: 'JSON.stringify(seen)' })))).toEqual(['visible', 'hidden', 'visible']);
    } finally {
      await run.close();
      server.close();
      rmSync(profileDirectory, { recursive: true, force: true });
    }
  }, 60_000);
});
