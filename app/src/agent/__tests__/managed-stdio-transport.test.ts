import { afterEach, describe, expect, it } from 'bun:test';
import { dirname, join } from 'path';
import { createMCPClient } from '@ai-sdk/mcp';
import { ManagedStdioMcpTransport } from '../managed-stdio-transport';
import { AisdkMcpClientFactory } from '../mcp-registry-adapters';

const FIXTURE = join(import.meta.dir, 'fixtures', 'stdio-server-fixture.ts');
const closedTransports = new WeakSet<ManagedStdioMcpTransport>();

async function startTransport(transport: ManagedStdioMcpTransport): Promise<number> {
  let pid: number | undefined;
  const onmessage = transport.onmessage;
  const onclose = transport.onclose;
  transport.onmessage = message => {
    if ('result' in message && message.result && typeof message.result === 'object'
      && 'pid' in message.result && typeof message.result.pid === 'number') pid = message.result.pid;
    onmessage?.(message);
  };
  transport.onclose = () => { closedTransports.add(transport); onclose?.(); };
  await transport.start();
  await waitFor(() => pid !== undefined);
  return pid!;
}

function launchArgs(extra: string[] = []): { command: string; args: string[]; env: Record<string, string> } {
  return {
    command: process.execPath,
    args: [FIXTURE, ...extra],
    env: {},
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition not met before timeout');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('ManagedStdioMcpTransport', () => {
  const transports: ManagedStdioMcpTransport[] = [];

  afterEach(async () => {
    for (const transport of transports.splice(0)) {
      await transport.close().catch(() => undefined);
    }
  });

  function track(transport: ManagedStdioMcpTransport): ManagedStdioMcpTransport {
    transports.push(transport);
    return transport;
  }

  it('passes only declared secrets to stdio tools and redacts malformed output without losing the reply', async () => {
    const previousToken = process.env.FIXTURE_TOKEN;
    const previousUndeclared = process.env.FIXTURE_UNDECLARED;
    const previousPath = process.env.PATH;
    const fixturePath = dirname(process.execPath);
    process.env.FIXTURE_TOKEN = 's3cret-value';
    process.env.FIXTURE_UNDECLARED = 'sidecar-secret';
    process.env.PATH = fixturePath;
    const errors: string[] = [];
    const factory = new AisdkMcpClientFactory({ resolve: () => undefined }, config =>
      createMCPClient({ ...config, onUncaughtError: error => { errors.push(String(error)); } }));

    try {
      const client = await factory.connect({
        id: 'stdio-fixture',
        displayName: 'Fixture',
        enabled: true,
        transport: { type: 'stdio', command: process.execPath, args: [FIXTURE, '--mcp'], envVarNames: ['FIXTURE_TOKEN'] },
        discoveredTools: [],
        toolPolicies: {},
      });
      try {
        const { check_environment: checkEnvironment } = await client.tools();
        if (!checkEnvironment?.execute) throw new Error('The stdio fixture tool was not discovered');
        const result = await checkEnvironment.execute({}, { messages: [], toolCallId: 'check-env', context: {} });
        expect(result).toMatchObject({
          structuredContent: { declared: true, path: fixturePath, undeclared: false },
        });
        expect(errors).toContainEqual(expect.stringContaining('not-json [redacted]'));
        expect(errors.join('\n')).not.toContain('s3cret-value');
      } finally {
        await client.close();
      }
    } finally {
      if (previousToken === undefined) delete process.env.FIXTURE_TOKEN;
      else process.env.FIXTURE_TOKEN = previousToken;
      if (previousUndeclared === undefined) delete process.env.FIXTURE_UNDECLARED;
      else process.env.FIXTURE_UNDECLARED = previousUndeclared;
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
  });

  it('does not confirm a Computer Use close that had to kill a server mid-call', async () => {
    const transport = track(new ManagedStdioMcpTransport({
      launch: launchArgs(['--ignore-stdin-eof', '--hang-tool-calls']),
      gracefulCloseTimeoutMs: 100,
      cancelToolCallsOnClose: true,
    }));
    const pid = await startTransport(transport);
    await transport.send({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'desktop_wait' } });
    // Its command child may outlive it, so the caller must fall back to the sidecar's process group.
    await expect(transport.close()).rejects.toThrow('did not stop');
    await waitFor(() => !isPidAlive(pid));
  });

  it('drops sends after the server exited without crashing the transport', async () => {
    const transport = track(new ManagedStdioMcpTransport({ launch: launchArgs() }));
    const errors: unknown[] = [];
    transport.onerror = (error) => errors.push(error);

    const pid = await startTransport(transport);
    process.kill(pid, 'SIGKILL');
    await waitFor(() => closedTransports.has(transport));

    await transport.send({ jsonrpc: '2.0', id: 9, method: 'ping' });
    await transport.close();

    expect(errors).toEqual([]);
  });
});

function isPidAlive(pid: number | null): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
