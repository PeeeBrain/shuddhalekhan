import { isLoopbackHost } from './validation';

/** A prewarm holds its socket for at most this long; the recording never waits on it. */
const PREWARM_TIMEOUT_MS = 5_000;

/**
 * The origin to prewarm, or null for anything that is not a remote HTTPS service: plain HTTP,
 * loopback, `.local` names, IP literals (LAN and private servers) and URLs that carry credentials.
 */
export function prewarmOrigin(endpoint: string): string | null {
  let url: URL;
  try { url = new URL(endpoint); } catch { return null; }
  const host = url.hostname.toLowerCase();
  const local = isLoopbackHost(host) || host.endsWith('.local') || host.includes(':') || /^\d+(\.\d+){3}$/.test(host);
  if (url.protocol !== 'https:' || local || url.username || url.password) return null;
  return url.origin;
}

/**
 * Opens the TLS connection that a later request to `endpoint` will reuse, so that request skips
 * DNS, TCP and TLS. The prewarm is a body-less GET to the origin root: no credentials, no redirects,
 * and the small body is read and dropped so the socket returns to the pool. It never throws and
 * never blocks the caller. `signal` (the recording's cancel) aborts it.
 * Use only when the real request follows within a few seconds: clients keep idle sockets briefly.
 */
export async function prewarmConnection(endpoint: string, send: typeof globalThis.fetch, signal?: AbortSignal): Promise<void> {
  const origin = prewarmOrigin(endpoint);
  if (!origin || signal?.aborted) return;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, PREWARM_TIMEOUT_MS);
  try {
    const response = await send(`${origin}/`, { method: 'GET', redirect: 'error', credentials: 'omit', signal: controller.signal });
    await response.arrayBuffer();
  } catch {
    // Silent by design: a failed prewarm only means the real request opens its own connection.
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
