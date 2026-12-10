import { expect, test } from 'bun:test';
import { runAgent } from '../agent';
import { defaultSettings } from '../settings';
import { selectAgentProvider } from '../providers';
import { responsesReply } from './model-stream';

// Use a reasoning model so the provider can trigger a second request by rejecting include.
const settings = { ...selectAgentProvider(defaultSettings, 'chatgpt'), agentEnabled: true, agentModel: 'gpt-5.4' };
const rejection = (status: number, error: Record<string, string>) =>
  // The SDK retries 429 and 5xx; a zero retry-after keeps those cases fast.
  Response.json({ error }, { status, headers: { 'retry-after-ms': '0' } });

function run(fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  let issued = 0;
  return runAgent({ transcript: 'Hello.', settings, signal: new AbortController().signal,
    fetch: Object.assign(fetch, { preconnect: globalThis.fetch.preconnect }),
    onStatus: () => {}, approve: async () => true, getChatGptAccessToken: async () => `token-${++issued}` });
}

test('every plan request goes to the ChatGPT endpoint with a freshly read token and no redirects', async () => {
  const requests: Array<{ url: string; authorization: string | null; redirect?: RequestRedirect }> = [];
  const sessions = new Set<string | null>();
  const { text } = await run(async (input, init) => {
    requests.push({ url: String(input), authorization: new Headers(init?.headers).get('authorization'), redirect: init?.redirect });
    sessions.add(new Headers(init?.headers).get('session_id'));
    return requests.length === 1
      ? rejection(400, { param: 'include', code: 'subscription_sharing_unsupported_capability' })
      : responsesReply('Final café answer.');
  });
  expect(text).toBe('Final café answer.');
  expect(requests).toEqual([
    { url: 'https://api.openai.com/v1/responses', authorization: 'Bearer token-1', redirect: 'error' },
    { url: 'https://api.openai.com/v1/responses', authorization: 'Bearer token-2', redirect: 'error' },
  ]);
  // One session per run keeps the run's calls on one prompt cache, and the next run starts its own.
  expect([...sessions]).toEqual([expect.stringMatching(/^run-/)]);
  await run(async (_input, init) => {
    sessions.add(new Headers(init?.headers).get('session_id'));
    return responsesReply('Second answer.');
  });
  expect(sessions.size).toBe(2);
});

test('shows guidance for a failed plan request without leaking the provider body', async () => {
  const failure = run(async () => rejection(502, { code: 'unexpected_error', message: 'SECRET provider details' }));
  await expect(failure).rejects.toThrow('ChatGPT could not complete the request (HTTP 502)');
  await expect(failure).rejects.not.toThrow('SECRET');
});
