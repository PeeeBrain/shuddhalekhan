import { describe, expect, it } from 'bun:test';
import { simulateReadableStream, tool } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { z } from 'zod';
import { runAgentLoop } from '@shuddhalekhan/shared/agent-loop';

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } };
const callTool = (id: string) => ({ stream: simulateReadableStream({ chunks: [{ type: 'stream-start' as const, warnings: [] },
  { type: 'tool-call' as const, toolCallId: id, toolName: 'screenshot', input: '{}' }, { type: 'finish' as const, finishReason: { unified: 'tool-calls' as const, raw: undefined }, usage }] }) });
const answer = () => ({ stream: simulateReadableStream({ chunks: [{ type: 'stream-start' as const, warnings: [] }, { type: 'text-start' as const, id: 'a' },
  { type: 'text-delta' as const, id: 'a', delta: 'Done.' }, { type: 'text-end' as const, id: 'a' }, { type: 'finish' as const, finishReason: { unified: 'stop' as const, raw: undefined }, usage }] }) });

// A real 1280x720 JPEG is ~100 KB of base64: costed by length, one screenshot would clear the whole history.
const image = 'A'.repeat(150_000);
const screenshot = tool({
  description: 'Screenshot the page.',
  inputSchema: z.object({}),
  execute: async () => ({ text: 'Legend', image }),
  toModelOutput: ({ output }) => ({ type: 'content', value: [{ type: 'text', text: output.text }, { type: 'file', mediaType: 'image/jpeg', data: { type: 'data', data: output.image } }] }),
});

async function run(toolResultImages: boolean) {
  const replies = [callTool('s1'), callTool('s2'), answer()];
  const model = new MockLanguageModelV4({ doStream: async () => replies.shift()! });
  await runAgentLoop({
    client: { model, providerOptions: {}, toolResultImages },
    instructions: 'Test.',
    messages: [{ role: 'user', content: 'Look twice.' }],
    tools: { screenshot },
    signal: new AbortController().signal,
    onStatus: () => {},
    requestToolApproval: async () => ({ approved: true }),
  });
  return model.doStreamCalls[2]!.prompt;
}

describe('tool result images', () => {
  it('keep both screenshots in a Responses request', async () => {
    const prompt = await run(true);
    const outputs = prompt.flatMap(message => message.role === 'tool' ? message.content.flatMap(part => part.type === 'tool-result' ? [part.output] : []) : []);
    expect(outputs.map(output => output.type)).toEqual(['content', 'content']);
  });

  it('cap a huge text part of a content result instead of compacting forever', async () => {
    const huge = tool({
      description: 'Read a page.', inputSchema: z.object({}), execute: async () => 'x'.repeat(500_000),
      toModelOutput: ({ output }) => ({ type: 'content', value: [{ type: 'text', text: output }] }),
    });
    const replies = [{ stream: simulateReadableStream({ chunks: [{ type: 'stream-start' as const, warnings: [] },
      { type: 'tool-call' as const, toolCallId: 'r1', toolName: 'read', input: '{}' }, { type: 'finish' as const, finishReason: { unified: 'tool-calls' as const, raw: undefined }, usage }] }) }, answer()];
    const model = new MockLanguageModelV4({ doStream: async () => replies.shift()! });
    await runAgentLoop({ client: { model, providerOptions: {}, toolResultImages: true }, instructions: 'Test.', messages: [{ role: 'user', content: 'Read.' }],
      tools: { read: huge }, signal: new AbortController().signal, onStatus: () => {}, requestToolApproval: async () => ({ approved: true }) });
    const sent = JSON.stringify(model.doStreamCalls[1]!.prompt);
    expect(sent.length).toBeLessThan(150_000);
    expect(sent).toContain('Tool result truncated');
  });

  it('move into user messages for Chat Completions, so the model sees an image and not base64 text', async () => {
    const prompt = await run(false);
    const toolOutputs = prompt.flatMap(message => message.role === 'tool' ? message.content.flatMap(part => part.type === 'tool-result' ? [part.output] : []) : []);
    expect(toolOutputs.every(output => output.type === 'text' && !output.value.includes(image))).toBe(true);
    const userImages = prompt.flatMap(message => message.role === 'user' ? message.content.filter(part => part.type === 'file') : []);
    expect(userImages).toHaveLength(2);
    expect(prompt.map(message => message.role)).toEqual(['system', 'user', 'assistant', 'tool', 'user', 'assistant', 'tool', 'user']);
  });
});
