import { expect, test } from 'bun:test';
import { defaultSettings, mobileSettingsSchema } from '../settings';
import { selectAgentApiMode, selectAgentProvider, selectTranscriptionProvider } from '../providers';

test('disabled Agent Mode leaves Dictation independent of unused agent and MCP endpoints', () => {
  const settings = { ...defaultSettings, agentEnabled: false, agentEndpoint: 'unfinished',
    mcpServers: [{ id: 'one', name: 'Local tools', endpoint: 'http://192.168.1.10:3000/mcp', enabled: true, token: '' }],
  };
  expect(mobileSettingsSchema.safeParse(settings).success).toBe(true);
  expect(mobileSettingsSchema.safeParse({ ...settings, agentEnabled: true }).success).toBe(false);
});

test.each(['', 'unfinished'])('on-device transcription can save a dormant endpoint (%j)', transcriptionEndpoint => {
  const local = { ...defaultSettings, transcriptionSource: 'on-device', transcriptionEndpoint };
  expect(mobileSettingsSchema.safeParse(local).success).toBe(true);
  expect(mobileSettingsSchema.safeParse({ ...local, transcriptionSource: 'endpoint' }).success).toBe(false);
});

test('on-device Dictation still validates the enabled agent endpoint', () => {
  const local = { ...defaultSettings, transcriptionSource: 'on-device', agentEnabled: true };
  expect(mobileSettingsSchema.safeParse(local).success).toBe(true);
  expect(mobileSettingsSchema.safeParse({ ...local, agentEndpoint: 'unfinished' }).success).toBe(false);
});

test('on-device transcription accepts regional variants and Marathi, and rejects languages it lacks', () => {
  const local = { ...defaultSettings, transcriptionSource: 'on-device' };
  expect(mobileSettingsSchema.parse({ ...local, language: 'English (India)' }).language).toBe('en-IN');
  expect(mobileSettingsSchema.safeParse({ ...local, language: 'mr-IN' }).success).toBe(true);
  expect(mobileSettingsSchema.safeParse({ ...local, language: 'ja' }).success).toBe(false);
  expect(mobileSettingsSchema.safeParse({ ...local, language: 'ja', transcriptionSource: 'endpoint' }).success).toBe(true);
});

test('switching providers never carries a credential to the new service', () => {
  const keyed = { ...defaultSettings, transcriptionKey: 'openai-secret', googleServiceAccount: '{}', agentKey: 'agent-secret' };
  expect(selectTranscriptionProvider(keyed, 'sarvam')).toMatchObject({ transcriptionKey: '', googleServiceAccount: '' });
  expect(selectAgentProvider(keyed, 'openrouter')).toMatchObject({ agentKey: '', agentApiMode: 'chat-completions' });
});

test('changing the agent API keeps a standard endpoint pointed at that API', () => {
  const openai = selectAgentProvider(defaultSettings, 'azure-openai');
  const azure = { ...openai, agentEndpoint: 'https://r.openai.azure.com/openai/v1/responses' };
  expect(selectAgentApiMode(azure, 'chat-completions').agentEndpoint).toBe('https://r.openai.azure.com/openai/v1/chat/completions');
  expect(mobileSettingsSchema.safeParse({ ...azure, agentEnabled: true, agentModel: 'd', agentProvider: 'openrouter' }).success).toBe(false);
});

test('ChatGPT selection clears the API key and model and requires a model before enabling Agent Mode', () => {
  const settings = selectAgentProvider({ ...defaultSettings, agentKey: 'old-secret', agentCache: true }, 'chatgpt');
  expect(settings).toMatchObject({ agentKey: '', agentModel: '', agentAuth: 'none', agentApiMode: 'responses', agentCache: false });
  expect(mobileSettingsSchema.safeParse({ ...settings, agentEnabled: true }).success).toBe(false);
  const configured = { ...settings, agentEnabled: true, agentModel: 'listed-model' };
  expect(mobileSettingsSchema.safeParse(configured).success).toBe(true);
  for (const invalid of [{ agentEndpoint: 'https://other.example/responses' }, { agentAuth: 'bearer' }, { agentKey: 'secret' },
    { agentApiMode: 'chat-completions' }, { agentCache: true }]) {
    expect(mobileSettingsSchema.safeParse({ ...configured, ...invalid }).success).toBe(false);
  }
  expect(selectAgentApiMode(configured, 'chat-completions')).toEqual(configured);
});

test('custom instructions accept 4000 characters and reject longer entries', () => {
  const customInstructions = 'x'.repeat(4000);
  expect(mobileSettingsSchema.parse({ ...defaultSettings, customInstructions }).customInstructions).toBe(customInstructions);
  expect(mobileSettingsSchema.safeParse({ ...defaultSettings, customInstructions: customInstructions + 'x' }).success).toBe(false);
});

test('leaving Sarvam keeps a Latin output script, because only Sarvam writes code-mixed text', () => {
  const sarvam = { ...defaultSettings, transcriptionProvider: 'sarvam' as const, transcriptionScript: 'codemix' as const };
  expect(selectTranscriptionProvider(sarvam, 'openai').transcriptionScript).toBe('roman');
});
