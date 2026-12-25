import { afterAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAgent } from '../runtime';
import type { AgentRuntimeCallbacks } from '../runtime';
import { learnAgentMemory } from '../memory';

const streamTextMock = mock();
const generateTextMock = mock();
const isStepCountMock = mock((n: number) => ({ stepCount: n }));
const createMCPClientMock = mock();
const actualAi = { ...await import('ai') };
const actualMcp = { ...await import('@ai-sdk/mcp') };

mock.module('ai', () => ({
  streamText: streamTextMock,
  generateText: generateTextMock,
  Output: actualAi.Output,
  isStepCount: isStepCountMock,
}));

mock.module('@ai-sdk/mcp', () => ({
  createMCPClient: createMCPClientMock,
}));

afterAll(() => {
  mock.module('ai', () => actualAi);
  mock.module('@ai-sdk/mcp', () => actualMcp);
});

const baseConfig = {
  whisperUrl: 'http://localhost:8080/inference',
  selectedDeviceId: null,
  removeFillerWords: true,
  agent: {
    enabled: true,
      provider: {
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'openai/gpt-4.1-mini',
        apiKeyEnvVar: 'OPENROUTER_API_KEY',
        thinkingEnabled: true,
        reasoningEffort: 'high' as const,
      },
    mcpServers: [],
  },
};

describe('runAgent', () => {
  beforeEach(() => {
    streamTextMock.mockClear();
    generateTextMock.mockReset();
    isStepCountMock.mockClear();
    createMCPClientMock.mockClear();
    delete process.env.OPENROUTER_API_KEY;
  });

  it('reports the provider error carried by an AI SDK error stream part', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-test';
    streamTextMock.mockImplementation(() => makeStreamResult({
      text: '',
      steps: [],
      toolCalls: [],
      toolResults: [],
      streamParts: [{
        type: 'error',
        error: {
          message: 'Provider rejected the request',
          statusCode: 400,
          responseBody: { error: 'Unsupported reasoning option' },
        },
      }],
    }));
    const callbacks = makeCallbacks();

    await runAgent('run-1', 'hello', baseConfig as never, {}, new AbortController().signal, callbacks);

    expect(callbacks.onFailed).toHaveBeenCalledWith(
      expect.stringContaining('The provider rejected the request settings.')
    );
    expect(callbacks.onAudit).toHaveBeenCalledWith('run_failed', expect.objectContaining({
      diagnostic: expect.objectContaining({ kind: 'unsupported', statusCode: 400 }),
    }));
  });

  it('puts custom instructions in a system prompt that stays byte-identical across runs', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-test';
    streamTextMock.mockImplementation(() => makeStreamResult({
      text: 'Done',
      steps: [{ toolCalls: [], toolResults: [] }],
      toolCalls: [],
      toolResults: [],
    }));
    const config = { ...baseConfig, agent: { ...baseConfig.agent, customInstructions: '  Reply in French.\n' } };

    await runAgent('run-1', 'hello', config as never, {}, new AbortController().signal, makeCallbacks());
    await runAgent('run-2', 'what time is it?', config as never, {}, new AbortController().signal, makeCallbacks());

    const first = streamTextMock.mock.calls[0]?.[0].instructions.content;
    const second = streamTextMock.mock.calls[1]?.[0].instructions.content;
    expect(first).toEndWith('Reply in French.\n</user_instructions>');
    expect(second).toBe(first);
    expect(streamTextMock.mock.calls[0]?.[0].messages[0].content).not.toContain('Reply in French.');
  });

  it('spends one step budget across approval pauses and forces a tool-free answer on the last step', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-test';
    const step = { toolCalls: [{ toolName: 'srv1__search' }], toolResults: [] };
    type Prepared = { messages: Array<{ role: string }>; toolChoice?: string };
    const prepared: Prepared[] = [];
    streamTextMock
      .mockImplementationOnce(() => makeStreamResult({
        text: '', steps: Array.from({ length: 29 }, () => step), toolCalls: [], toolResults: [],
        streamParts: [makeApprovalRequest('approval-1', 'call-1', 'srv1__search', {})],
      }))
      .mockImplementationOnce((options: { prepareStep(input: { messages: unknown[]; stepNumber: number }): Prepared }) => {
        prepared.push(options.prepareStep({ messages: [{ role: 'user', content: 'hello' }], stepNumber: 0 }));
        return makeStreamResult({ text: 'Searched twice; one search remains.', steps: [{ toolCalls: [], toolResults: [] }], toolCalls: [], toolResults: [] });
      });

    const callbacks = makeCallbacks();
    await runAgent('run-1', 'hello', baseConfig as never, {}, new AbortController().signal, callbacks);

    expect(isStepCountMock.mock.calls).toEqual([[30], [1]]);
    expect(prepared[0]?.toolChoice).toBe('none');
    expect(prepared[0]?.messages.at(-1)).toMatchObject({ role: 'user', content: [{ text: expect.stringContaining('maximum number of steps') }] });
    expect(callbacks.onCompleted).toHaveBeenCalledWith('Searched twice; one search remains.', expect.arrayContaining(['The agent reached its step limit.']), expect.anything());
  });

  it('marks an answer cut off at the output limit even when the tool list is too long to show', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-test';
    const tool = (toolName: string) => ({ toolCalls: [{ toolName }], toolResults: [] });
    streamTextMock.mockImplementation(() => makeStreamResult({
      text: 'Half an ans',
      steps: [tool('a'), tool('b'), tool('c'), { toolCalls: [], toolResults: [], finishReason: 'length' }],
      toolCalls: [],
      toolResults: [],
    }));

    const callbacks = makeCallbacks();
    await runAgent('run-1', 'hello', baseConfig as never, {}, new AbortController().signal, callbacks);

    expect(callbacks.onCompleted).toHaveBeenCalledWith(expect.stringContaining("Cut off at the model's output limit"), expect.anything(), expect.anything());
  });

  it('denies tools still requested on the last step so the conversation stays valid to reply to', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-test';
    const step = { toolCalls: [{ toolName: 'srv1__send' }], toolResults: [] };
    const approvedResult = { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'call-1', toolName: 'srv1__send', output: { type: 'text', value: 'sent' } }] };
    streamTextMock
      .mockImplementationOnce(() => makeStreamResult({
        text: '', steps: Array.from({ length: 29 }, () => step), toolCalls: [], toolResults: [],
        streamParts: [makeApprovalRequest('approval-1', 'call-1', 'srv1__send', {})],
      }))
      // The model ignores `toolChoice: none` on the final step and asks again.
      .mockImplementationOnce(() => makeStreamResult({
        text: '', steps: [step], toolCalls: [], toolResults: [],
        streamParts: [makeApprovalRequest('approval-2', 'call-2', 'srv1__send', {})],
        responseMessages: [approvedResult, { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'call-2', toolName: 'srv1__send', input: {} }] }],
      }));

    const messages = await runAgent('run-1', 'hello', baseConfig as never, {}, new AbortController().signal, makeCallbacks());

    expect(messages).toContainEqual(approvedResult);
    expect(messages?.at(-1)).toMatchObject({ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'call-2', output: { type: 'execution-denied' } }] });
  });

  it('continues a previous conversation by sending its messages before the new command', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-test';
    const answer = { role: 'assistant', content: 'Which city?' };
    streamTextMock.mockImplementation(() => makeStreamResult({
      text: 'Which city?', steps: [{ toolCalls: [], toolResults: [] }], toolCalls: [], toolResults: [], responseMessages: [answer],
    }));
    const signal = new AbortController().signal;

    const conversation = await runAgent('run-1', 'weather', baseConfig as never, {}, signal, makeCallbacks());
    await runAgent('run-2', 'Pune', baseConfig as never, {}, signal, makeCallbacks(), undefined, undefined, conversation ?? []);

    // The loop appends each response to the array it passed in, so compare only what was sent.
    expect(streamTextMock.mock.calls[1]?.[0].messages.slice(0, 3)).toEqual([
      { role: 'user', content: expect.stringContaining('\n\nweather') },
      answer,
      { role: 'user', content: expect.stringContaining('\n\nPune') },
    ]);
  });

  it('prompts for multiple approval requests sequentially and resumes once with batched responses', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-test';
    streamTextMock
      .mockImplementationOnce(() => makeStreamResult({
        text: '',
        steps: [],
        toolCalls: [],
        toolResults: [],
        streamParts: [
          makeApprovalRequest('approval-1', 'call-1', 'srv1__send', { to: 'a@example.com' }),
          makeApprovalRequest('approval-2', 'call-2', 'srv1__delete', { id: 'msg-1' }),
        ],
        responseMessages: [
          {
            role: 'assistant',
            content: [
              { type: 'tool-call', toolCallId: 'call-1', toolName: 'srv1__send', input: { to: 'a@example.com' } },
              { type: 'tool-approval-request', approvalId: 'approval-1', toolCallId: 'call-1' },
              { type: 'tool-call', toolCallId: 'call-2', toolName: 'srv1__delete', input: { id: 'msg-1' } },
              { type: 'tool-approval-request', approvalId: 'approval-2', toolCallId: 'call-2' },
            ],
          },
        ],
      }))
      .mockImplementationOnce(() => makeStreamResult({
        text: 'Handled decisions.',
        steps: [],
        toolCalls: [],
        toolResults: [],
      }));

    const callbacks = makeCallbacks();
    callbacks.requestToolApproval
      .mockImplementationOnce(async () => ({ approved: true }))
      .mockImplementationOnce(async () => ({ approved: false, message: 'Do not delete.' }));

    await runAgent('run-1', 'send and delete', baseConfig as never, {}, new AbortController().signal, callbacks);

    expect(callbacks.requestToolApproval).toHaveBeenNthCalledWith(1, {
      serverId: 'srv1',
      toolName: 'send',
      modelToolName: 'srv1__send',
      arguments: { to: 'a@example.com' },
      toolCallId: 'call-1',
    });
    expect(callbacks.requestToolApproval).toHaveBeenNthCalledWith(2, {
      serverId: 'srv1',
      toolName: 'delete',
      modelToolName: 'srv1__delete',
      arguments: { id: 'msg-1' },
      toolCallId: 'call-2',
    });
    expect(streamTextMock).toHaveBeenCalledTimes(2);
    expect(streamTextMock.mock.calls[1]?.[0].messages.at(-1)).toEqual({
      role: 'tool',
      content: [
        {
          type: 'tool-approval-response',
          approvalId: 'approval-1',
          approved: true,
          reason: 'User approved tool execution.',
        },
        {
          type: 'tool-approval-response',
          approvalId: 'approval-2',
          approved: false,
          reason: 'Do not delete.',
        },
      ],
    });
  });

  it('calls onCancelled when aborted', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-test';
    streamTextMock.mockImplementation(() => {
      return {
        text: new Promise((_resolve, reject) => {
          queueMicrotask(() => reject(new Error('aborted')));
        }),
        steps: Promise.resolve([]),
        toolCalls: Promise.resolve([]),
        toolResults: Promise.resolve([]),
      };
    });

    const callbacks = makeCallbacks();
    const controller = new AbortController();
    controller.abort();

    await runAgent('run-1', 'hello', baseConfig as never, {}, controller.signal, callbacks);

    expect(callbacks.onCancelled).toHaveBeenCalled();
  });

  it('turns an empty no-tool model completion into a degraded visible response', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-test';
    streamTextMock.mockReturnValue({
      text: Promise.resolve(''),
      steps: Promise.resolve([{ toolCalls: [], toolResults: [] }]),
      responseMessages: Promise.resolve([]),
      toolCalls: Promise.resolve([]),
      toolResults: Promise.resolve([]),
    });

    const callbacks = makeCallbacks();
    await runAgent('run-1', 'say hello', baseConfig as never, {}, new AbortController().signal, callbacks);

    expect(callbacks.onAudit).toHaveBeenCalledWith('empty_response_degraded', {
      toolNames: [],
      hadToolActivity: false,
    });
    expect(callbacks.onCompleted).toHaveBeenCalledWith(
      "The agent didn't provide an answer.",
      [],
      [],
    );
  });

  it('completes the answer while memory learning still waits on its model, then saves what it learned', async () => {
    process.env.OPENROUTER_API_KEY = 'sk-test';
    streamTextMock.mockImplementation(() => makeStreamResult({
      text: 'The answer is 42.', steps: [{ toolCalls: [], toolResults: [] }], toolCalls: [], toolResults: [],
    }));
    let finishLearning: (value: unknown) => void = () => undefined;
    generateTextMock.mockReturnValue(new Promise(resolve => { finishLearning = resolve; }));
    const commitMemory = mock(async () => ({ saved: true as const }));
    const callbacks = makeCallbacks();
    const config = { ...baseConfig, agent: { ...baseConfig.agent, memoryEnabled: true } };
    const context = { skillsDirectory: mkdtempSync(join(tmpdir(), 'skills-')), memory: { revision: '0:start', markdown: '' } };
    const learnings: Array<Promise<unknown>> = [];
    let answered = false;
    callbacks.onCompleted = mock(() => { answered = true; });

    const run = runAgent('run-1', 'My name is Asha.', config as never, {}, new AbortController().signal, {
      ...callbacks,
      commitMemory,
      learnMemory: (command, memory) => learnings.push(learnAgentMemory({
        agentRunId: 'run-1', transcript: command, config: config as never, memory, signal: new AbortController().signal,
        callbacks: { commitMemory, onAudit: callbacks.onAudit },
      })),
    }, undefined, context);
    // Yields once so anything still awaiting the model would have run; learning is pending, so the answer must not wait for it.
    await new Promise(resolve => setImmediate(resolve));

    expect(answered).toBe(true);
    expect(commitMemory).not.toHaveBeenCalled();
    await run;
    finishLearning({ usage: { inputTokens: 1, outputTokens: 1 }, output: { updates: [{ previous: null, text: 'The user is called Asha.' }] } });
    await learnings[0];
    expect(commitMemory).toHaveBeenCalledWith('0:start', [{ previous: null, text: 'The user is called Asha.' }]);
  });
});

function makeCallbacks(): AgentRuntimeCallbacks & { [K in keyof AgentRuntimeCallbacks]: ReturnType<typeof mock> } {
  return {
    onStatus: mock(() => undefined),
    onSteps: mock(() => undefined),
    onCompleted: mock(() => undefined),
    onFailed: mock(() => undefined),
    onCancelled: mock(() => undefined),
    requestToolApproval: mock(async () => ({ approved: true })),
    onAudit: mock(() => undefined),
  };
}

function makeStreamResult(result: {
  text: string;
  steps: Array<{ toolCalls: Array<{ toolName: string }>; toolResults: unknown[]; finishReason?: string }>;
  toolCalls: unknown[];
  toolResults: unknown[];
  streamParts?: Array<{ type: string; text?: string; toolName?: string; error?: unknown; approvalId?: string; toolCall?: { toolName: string; input: unknown } }>;
  responseMessages?: unknown[];
}) {
  const streamParts = result.streamParts;
  return {
    text: Promise.resolve(result.text),
    stream: streamParts ? toAsyncIterable(streamParts) : undefined,
    responseMessages: Promise.resolve(result.responseMessages ?? []),
    steps: Promise.resolve(result.steps),
    toolCalls: Promise.resolve(result.toolCalls),
    toolResults: Promise.resolve(result.toolResults),
  };
}

function makeApprovalRequest(approvalId: string, toolCallId: string, toolName: string, input: unknown) {
  return {
    type: 'tool-approval-request',
    approvalId,
    toolCall: { toolCallId, toolName, input },
  };
}

async function* toAsyncIterable<T>(chunks: T[]): AsyncIterable<T> {
  for (const chunk of chunks) yield chunk;
}
