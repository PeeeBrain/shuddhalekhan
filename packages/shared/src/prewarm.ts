/** A prewarm holds its socket for at most this long; the recording never waits on it. */
const PREWARM_TIMEOUT_MS = 5_000;

/** API hosts of the cloud services the app has presets for. Any other name, such as an Azure VM's, may be the user's own server, so it only ever gets real requests. */
const CLOUD_DOMAINS = ['openai.com', 'chatgpt.com', 'openrouter.ai', 'sarvam.ai', 'googleapis.com',
  'openai.azure.com', 'services.ai.azure.com', 'cognitiveservices.azure.com', 'api.cognitive.microsoft.com'];

function isCloudService(url: URL): boolean {
  return url.protocol === 'https:' && !url.username && !url.password
    && CLOUD_DOMAINS.some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
}

/**
 * Opens the TLS connection that a later request to a cloud `endpoint` will reuse, so that request skips
 * DNS, TCP and TLS. Sends one GET without body, credentials or query to the endpoint's own address, where an API
 * answers with a small error (its home page can be large), and drops the reply so the socket returns to the pool.
 * It never throws and never blocks the caller. `signal` (the recording's cancel) aborts it.
 * Use only when the real request follows within a few seconds: clients keep idle sockets briefly.
 */
export async function prewarmConnection(endpoint: string, send: typeof globalThis.fetch, signal?: AbortSignal): Promise<void> {
  let url: URL;
  try { url = new URL(endpoint); } catch { return; }
  if (!isCloudService(url) || signal?.aborted) return;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, PREWARM_TIMEOUT_MS);
  try {
    const response = await send(url.origin + url.pathname, { method: 'GET', redirect: 'error', credentials: 'omit', signal: controller.signal });
    await response.arrayBuffer();
  } catch {
    // Silent by design: a failed prewarm only means the real request opens its own connection.
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
