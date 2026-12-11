import { afterEach, describe, expect, it, mock } from 'bun:test';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AgentSettings } from '../AgentSettings';
import type { SettingsIpc } from '../settings-ipc';
import type { SettingsSectionProps } from '../settings-section-props';
import type {
  AgentProviderConfig,
  AgentProviderTestResult,
  AgentProviderValidation,
  AppConfig,
  ChatGptAccountStatus,
  ChatGptModel,
} from '../../../types/ipc';

afterEach(cleanup);

const OK: AgentProviderValidation = { issues: [], credentials: 'available' };
const SIGNED_IN: ChatGptAccountStatus = { state: 'signed-in', email: 'me@example.com', planUsage: true };
const MODELS: ChatGptModel[] = [
  { slug: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol' },
  { slug: 'gpt-6-luna', displayName: 'GPT-6 Luna' },
];
const CHATGPT: Partial<AgentProviderConfig> = {
  kind: 'chatgpt', baseUrl: 'https://api.openai.com/v1', apiMode: 'responses', auth: 'bearer', model: '',
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function passedResult(checkedAt = '2026-10-13T10:00:00.000Z'): AgentProviderTestResult {
  return {
    checkedAt,
    validation: OK,
    streaming: { status: 'passed', message: 'Streamed a reply.' },
    tools: { status: 'passed', message: 'Completed a tool round trip.' },
    warnings: [],
  };
}

/** Renders AgentSettings against a tiny in-memory config so commits re-render like the real window. */
async function renderAgent({
  provider = {},
  validate = () => Promise.resolve(OK),
  test = () => Promise.resolve(passedResult()),
  saveFails = false,
}: {
  provider?: Partial<AgentProviderConfig>;
  validate?: (provider: AgentProviderConfig) => Promise<AgentProviderValidation>;
  test?: (provider: AgentProviderConfig) => Promise<AgentProviderTestResult>;
  /** Like real persistence on a rejected save: the saved config is restored. */
  saveFails?: boolean;
} = {}) {
  let agent: AppConfig['agent'] = {
    enabled: true,
    provider: {
      kind: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'openai/gpt-4.1-mini',
      apiKeyEnvVar: 'OPENROUTER_API_KEY',
      ...provider,
    },
    mcpServers: [],
  };
  const settingsIpc = {
    validateAgentProvider: mock(validate),
    testAgentProvider: mock(test),
    cancelAgentProviderTest: mock(() => Promise.resolve()),
    onAgentProviderInvalidated: mock(() => () => undefined),
    getCredentialStatus: mock(() => Promise.resolve({ available: true as const, exists: false })),
    getChatGptStatus: mock((): Promise<ChatGptAccountStatus> => Promise.resolve({ state: 'signed-out' })),
    signInChatGpt: mock(() => Promise.resolve(SIGNED_IN)),
    signOutChatGpt: mock((): Promise<ChatGptAccountStatus> => Promise.resolve({ state: 'signed-out' })),
    listChatGptModels: mock(() => Promise.resolve(MODELS)),
    onChatGptChanged: mock(() => () => undefined),
    listSkills: mock(() => Promise.resolve([])),
  };
  const commit = mock(async (_key: 'agent', value: AppConfig['agent']) => {
    if (!saveFails) agent = value;
    view.rerender(<AgentSettings {...props()} />);
  });
  const props = () => ({
    config: { agent } as AppConfig,
    persistence: { commit, fieldErrors: {}, clearFieldError: () => undefined, toast: null },
    settingsIpc: settingsIpc as unknown as SettingsIpc,
  }) as unknown as SettingsSectionProps;
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<AgentSettings {...props()} />);
  });
  return {
    settingsIpc,
    commit,
    lastProvider: () => agent.provider,
    updateProvider: (patch: Partial<AgentProviderConfig>) => act(async () => {
      agent = { ...agent, provider: { ...agent.provider, ...patch } };
      view.rerender(<AgentSettings {...props()} />);
    }),
    updateAgent: (patch: Partial<AppConfig['agent']>) => act(async () => {
      agent = { ...agent, ...patch };
      view.rerender(<AgentSettings {...props()} />);
    }),
  };
}

/** Clicks inside an async act so the re-validation a commit triggers settles before assertions. */
const click = (element: HTMLElement) => act(async () => { fireEvent.click(element); });

async function chooseOption(combobox: string, option: string) {
  fireEvent.click(screen.getByRole('combobox', { name: combobox }));
  await click(await screen.findByRole('option', { name: option }));
}

async function startTest() {
  const button = await screen.findByRole('button', { name: 'Test model' });
  await waitFor(() => expect(button).toBeEnabled());
  await click(button);
}

describe('AgentSettings capabilities', () => {
  it('recounts skills when a plugin that bundles one is installed', async () => {
    const { settingsIpc, updateAgent } = await renderAgent();
    const skillsRow = () => screen.getByRole('button', { name: 'Skills' });
    await waitFor(() => expect(skillsRow()).toHaveAccessibleDescription(/None/));

    settingsIpc.listSkills.mockImplementation(() => Promise.resolve([{ enabled: true }] as never));
    await updateAgent({ plugins: [{ id: 'notes' }] as never });

    await waitFor(() => expect(skillsRow()).toHaveAccessibleDescription(/1 on/));
  });
});

describe('AgentSettings custom instructions', () => {
  it('keeps typed instructions when the save is rejected', async () => {
    const { commit } = await renderAgent({ saveFails: true });
    const field = screen.getByRole('textbox', { name: 'Custom instructions' });

    fireEvent.change(field, { target: { value: 'Reply in French.' } });
    await click(screen.getByRole('button', { name: 'Save instructions' }));

    expect(commit).toHaveBeenCalledWith('agent', expect.objectContaining({ customInstructions: 'Reply in French.' }), 'agent-custom-instructions');
    expect(field).toHaveValue('Reply in French.');
    expect(screen.getByRole('button', { name: 'Save instructions' })).toBeEnabled();
  });
});

describe('AgentSettings provider kind', () => {
  it('never clobbers a custom URL and labels Azure models as deployments', async () => {
    const { lastProvider } = await renderAgent({
      provider: { kind: 'openai-compatible', baseUrl: 'https://my-res.openai.azure.com/openai/v1' },
    });

    await chooseOption('Provider', 'Azure OpenAI (v1)');

    expect(lastProvider()).toMatchObject({
      kind: 'azure-openai',
      baseUrl: 'https://my-res.openai.azure.com/openai/v1',
      auth: 'api-key',
      apiMode: 'responses',
    });
    expect(screen.getByRole('textbox', { name: 'Deployment name' })).toBeInTheDocument();
    expect(screen.getByText('https://my-res.openai.azure.com/openai/v1/responses')).toBeInTheDocument();
  });

  it('lets an OpenAI profile on a LAN gateway explicitly allow plain HTTP and keep Responses', async () => {
    const { lastProvider } = await renderAgent({
      provider: { kind: 'openai', apiMode: 'responses', baseUrl: 'http://192.168.1.20:4000/v1' },
    });

    await click(screen.getByRole('button', { name: 'Advanced' }));
    const toggle = screen.getByRole('switch', { name: 'Allow plain HTTP' });
    expect(toggle).not.toBeChecked();
    await click(toggle);

    expect(lastProvider()).toMatchObject({ kind: 'openai', apiMode: 'responses', allowInsecureHttp: true });
  });
});

describe('AgentSettings provider checks', () => {
  it('ignores a late validation result for a provider that has since changed', async () => {
    const first = deferred<AgentProviderValidation>();
    const second = deferred<AgentProviderValidation>();
    const pending = [first, second];
    const { updateProvider } = await renderAgent({ validate: () => pending.shift()!.promise });

    await updateProvider({ model: 'openai/gpt-5' });
    await act(async () => second.resolve(OK));
    await act(async () => first.resolve({ issues: [{ field: 'model', message: 'Stale issue' }], credentials: 'available' }));

    expect(screen.queryByText('Stale issue')).not.toBeInTheDocument();
    expect(screen.queryByText(/issue to fix/)).not.toBeInTheDocument();
  });

  it('shows an actionable diagnostic with bounded technical details', async () => {
    await renderAgent({
      test: () => Promise.resolve({
        ...passedResult(),
        streaming: { status: 'failed', message: 'The provider rejected the request.' },
        tools: { status: 'not-checked', message: 'Tool calling was not checked.' },
        diagnostic: {
          kind: 'authentication',
          message: 'The API key was rejected.',
          action: 'Check the key for this provider.',
          statusCode: 401,
          requestId: 'req_123',
          details: 'x'.repeat(10_000),
        },
      }),
    });

    await startTest();

    expect(await screen.findByText('The API key was rejected.')).toBeInTheDocument();
    expect(screen.getByText('HTTP 401 · Request ID req_123')).toBeInTheDocument();
    expect(screen.getByText(/Model test did not pass/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Technical details' }));
    expect(screen.getByText(/^x+$/).textContent).toHaveLength(4000);
  });

  it('cancels an in-flight test and ignores its late result', async () => {
    const run = deferred<AgentProviderTestResult>();
    const { settingsIpc } = await renderAgent({ test: () => run.promise });

    await startTest();
    await click(screen.getByRole('button', { name: 'Cancel' }));
    await act(async () => run.resolve(passedResult()));

    expect(settingsIpc.cancelAgentProviderTest).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Streamed a reply.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Test model' })).toBeInTheDocument();
  });

  it('cancels and clears a pending test when Agent Mode is disabled', async () => {
    const run = deferred<AgentProviderTestResult>();
    const { settingsIpc } = await renderAgent({ test: () => run.promise });

    await startTest();
    await click(screen.getByRole('switch', { name: 'Enable Agent Mode' }));
    await click(await screen.findByRole('button', { name: 'Disable' }));
    await act(async () => run.resolve(passedResult()));

    expect(settingsIpc.cancelAgentProviderTest).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Testing the model…')).not.toBeInTheDocument();
    expect(screen.queryByText('Streamed a reply.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Test model' })).toBeDisabled();
  });
});

describe('AgentSettings ChatGPT plan', () => {
  it('signs in, picks a model from the account, and disconnects', async () => {
    const { settingsIpc, lastProvider } = await renderAgent({ provider: CHATGPT });

    await click(await screen.findByRole('button', { name: 'Continue with ChatGPT' }));

    expect(await screen.findByText('me@example.com')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Manage usage' })).toHaveAttribute('href', 'https://chatgpt.com/settings/usage');
    await chooseOption('Model', 'GPT-6 Luna');
    expect(lastProvider().model).toBe('gpt-6-luna');

    await click(screen.getByRole('button', { name: 'Disconnect' }));
    await click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Disconnect' }));

    expect(settingsIpc.signOutChatGpt).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('button', { name: 'Continue with ChatGPT' })).toBeInTheDocument();
  });
});
