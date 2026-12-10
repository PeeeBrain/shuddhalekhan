import { expect, test } from 'bun:test';
import { defaultSettings, mobileSettingsSchema } from '../settings';
import { selectAgentProvider, selectTranscriptionProvider } from '../providers';

test('disabled Agent Mode leaves Dictation independent of unused agent and MCP endpoints', () => {
  const settings = { ...defaultSettings, agentEnabled: false, agentEndpoint: 'unfinished',
    mcpServers: [{ id: 'one', name: 'Local tools', endpoint: 'http://192.168.1.10:3000/mcp', enabled: true, token: '' }],
  };
  expect(mobileSettingsSchema.safeParse(settings).success).toBe(true);
  expect(mobileSettingsSchema.safeParse({ ...settings, agentEnabled: true }).success).toBe(false);
});

test('switching providers never carries a credential to the new service', () => {
  const keyed = { ...defaultSettings, transcriptionKey: 'openai-secret', googleServiceAccount: '{}', agentKey: 'agent-secret' };
  expect(selectTranscriptionProvider(keyed, 'sarvam')).toMatchObject({ transcriptionKey: '', googleServiceAccount: '' });
  expect(selectAgentProvider(keyed, 'openrouter')).toMatchObject({ agentKey: '', agentApiMode: 'chat-completions' });
});
