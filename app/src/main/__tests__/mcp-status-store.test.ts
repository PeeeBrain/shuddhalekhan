import { describe, expect, it } from 'bun:test';
import { McpStatusStore } from '../mcp-status-store';

describe('McpStatusStore', () => {
  it('drops removed servers and resets the current generation to disconnected', () => {
    const store = new McpStatusStore();
    store.configure([{ id: 'mail' }, { id: 'files' }]);
    store.record({ serverId: 'mail', status: 'connected' });

    expect(store.configure([{ id: 'mail' }])).toEqual({
      revision: 3,
      servers: [{ serverId: 'mail', status: 'connected' }],
    });
    expect(store.reset()).toEqual({
      revision: 4,
      servers: [{ serverId: 'mail', status: 'disconnected' }],
    });
  });

  it('ignores stale sidecar events for a disabled server', () => {
    const store = new McpStatusStore();
    store.configure([{ id: 'mail', enabled: true }]);
    store.record({ serverId: 'mail', status: 'connected' });
    store.configure([{ id: 'mail', enabled: false }]);

    expect(store.record({ serverId: 'mail', status: 'connected' })).toEqual({
      revision: 3,
      servers: [{ serverId: 'mail', status: 'disconnected' }],
    });
  });
});
