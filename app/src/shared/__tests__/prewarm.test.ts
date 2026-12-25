import { describe, expect, it } from 'bun:test';
import { prewarmConnection } from '@shuddhalekhan/shared/prewarm';

type Sent = { url: string; init: RequestInit };

/** Records every prewarm request; `reject` makes the transport fail the way an unreachable host does. */
function recorder(reject = false) {
  const sent: Sent[] = [];
  const send = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), init: init ?? {} });
    if (reject) throw new TypeError('fetch failed');
    return new Response(null, { status: 404 });
  }) as typeof globalThis.fetch;
  return { send, sent };
}

describe('connection prewarm', () => {
  it('never contacts an endpoint that may be a self-hosted server, plain HTTP, or an address with credentials', async () => {
    for (const endpoint of [
      'http://api.openai.com/v1', 'https://localhost:8080/inference', 'https://192.168.1.20/v1',
      'https://[::1]:11434/v1', 'https://nas.local/v1', 'https://user:secret@api.openai.com/v1', 'https://ai.my-home.net/v1', 'https://notopenai.com/v1', 'https://my-vm.eastus.cloudapp.azure.com/v1',
    ]) {
      const { send, sent } = recorder();
      await prewarmConnection(endpoint, send);
      expect(sent).toHaveLength(0);
    }
  });

  it('sends one credential-free, body-less GET to the endpoint and swallows a transport failure', async () => {
    const { send, sent } = recorder(true);
    await expect(prewarmConnection('https://api.openai.com/v1/chat/completions?key=none', send)).resolves.toBeUndefined();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(sent[0]?.init).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'omit' });
    expect(sent[0]?.init.body).toBeUndefined();
    expect(new Headers(sent[0]?.init.headers).has('authorization')).toBe(false);
  });

  it('ends at once when the recording is cancelled, so a stalled host never holds the socket', async () => {
    const cancel = new AbortController();
    const stalled = ((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    })) as typeof globalThis.fetch;
    const prewarm = prewarmConnection('https://api.openai.com/v1', stalled, cancel.signal);
    cancel.abort();
    await expect(prewarm).resolves.toBeUndefined();
  });
});
