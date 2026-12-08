import { isStepCount, streamText, toolSearch, type FilePart, type LanguageModelUsage, type ModelMessage, type SystemModelMessage, type Tool, type ToolCallPart } from 'ai';
import { z } from 'zod';
import type { AgentModelClient } from './agent-model';
import { humanizeName, parseModelToolName } from './mcp';

/** Model calls allowed per command, counted across approval pauses. The last one must answer without tools. */
export const AGENT_MAX_STEPS = 30;
export const TOOL_SEARCH_TOOL = 'tool_search';
// ponytail: a count, not a token measure; a few tools cost less up front than a search step.
const DEFERRED_TOOLS_UP_FRONT = 10;
const toolSearchOutputSchema = z.object({ tools: z.array(z.object({ name: z.string() })) });
const TOOL_RESULT_CHAR_LIMIT = 100_000;
// ponytail: counts tool-result characters only (roughly 100k tokens); spoken commands and answers are small. Count tokens if a provider overflows first.
const CONTEXT_CHAR_BUDGET = 400_000;
const CLEARED_RESULT = '[Earlier tool result removed to save context. Call the tool again if you still need it.]';
// What an image costs against the character budget: about its token cost as text (a 1280x720 screenshot is about
// 1.1k tokens), not its base64 length, which would clear the whole history for one screenshot.
const IMAGE_CHARS = 4_500;
const WRAP_UP: ModelMessage = {
  role: 'user',
  content: 'You have reached the maximum number of steps. Do not call tools. Give a concise final response describing what completed and what remains.',
};

export type ToolApprovalDecision = { approved: true } | { approved: false; message: string };

type ApprovalRequestPart = {
  type: 'tool-approval-request';
  approvalId: string;
  toolCall: { toolCallId: string; toolName: string; input?: unknown };
};
type StreamPart =
  | { type: 'text-delta'; text?: string; textDelta?: string }
  | { type: 'error'; error: unknown }
  | ApprovalRequestPart
  | { type: string; [key: string]: unknown };

function isApprovalRequestPart(part: StreamPart): part is ApprovalRequestPart {
  return part.type === 'tool-approval-request'
    && typeof (part as { approvalId?: unknown }).approvalId === 'string'
    && typeof (part as { toolCall?: { toolName?: unknown } }).toolCall?.toolName === 'string';
}

/** One model step as the user sees it: what the model said, then the tools it called. */
export type AgentStep = { text: string; tools: string[] };

async function consumeStream(
  result: { text: PromiseLike<string>; stream?: AsyncIterable<StreamPart> },
  steps: AgentStep[],
  onSteps: (steps: AgentStep[]) => void,
): Promise<{ text: string; approvalRequests: ApprovalRequestPart[] }> {
  let streamed = '';
  const approvalRequests: ApprovalRequestPart[] = [];
  let streamError: unknown;
  const currentStep = () => steps.at(-1) ?? steps[steps.push({ text: '', tools: [] }) - 1];
  for await (const part of result.stream ?? []) {
    if (isApprovalRequestPart(part)) { approvalRequests.push(part); continue; }
    if (part.type === 'error') { streamError = part.error; continue; }
    if (part.type === 'start-step') { steps.push({ text: '', tools: [] }); continue; }
    if (part.type === 'tool-call' && typeof part.toolName === 'string') {
      currentStep().tools.push(parseModelToolName(part.toolName).toolName);
      onSteps(steps);
      continue;
    }
    if (part.type !== 'text-delta') continue;
    const text = typeof part.text === 'string' ? part.text : typeof part.textDelta === 'string' ? part.textDelta : '';
    const step = currentStep();
    if (!step.text && !text.trim()) continue;
    streamed += text;
    step.text += text;
    onSteps(steps);
  }
  if (streamError !== undefined) throw streamError;
  const finalText = await result.text;
  if (!streamed && finalText) {
    currentStep().text = finalText;
    onSteps(steps);
  }
  return { text: finalText || streamed, approvalRequests };
}

/**
 * Keeps a long run inside the model's context: one oversized tool result is truncated, and once the
 * results together pass the budget the oldest are replaced by a placeholder. Message structure is
 * never changed, so reasoning and tool-call pairs stay valid for every provider. Cleared ids are
 * remembered, so the prompt prefix stays stable (and cacheable) until the budget is passed again.
 */
function createCompactor() {
  const cleared = new Set<string>();
  const compact = (messages: ModelMessage[]): ModelMessage[] => {
    const kept: Array<{ id: string; size: number }> = [];
    const next = messages.map(message => message.role !== 'tool' ? message : { ...message, content: message.content.map(part => {
      if (part.type !== 'tool-result') return part;
      if (cleared.has(part.toolCallId)) return { ...part, output: { type: 'text' as const, value: CLEARED_RESULT } };
      if (part.output.type === 'content') {
        // Images stay whole; the text shares the same cap as a text result.
        let room = TOOL_RESULT_CHAR_LIMIT;
        let size = 0;
        const value = part.output.value.map(item => {
          if (item.type !== 'text') { size += IMAGE_CHARS; return item; }
          const text = item.text.length <= room ? item.text : `${item.text.slice(0, room)}\n[Tool result truncated: it was ${item.text.length} characters long.]`;
          room = Math.max(0, room - item.text.length);
          size += Math.min(text.length, TOOL_RESULT_CHAR_LIMIT);
          return text === item.text ? item : { ...item, text };
        });
        kept.push({ id: part.toolCallId, size });
        return { ...part, output: { ...part.output, value } };
      }
      const text = part.output.type === 'text' ? part.output.value : JSON.stringify(part.output);
      kept.push({ id: part.toolCallId, size: Math.min(text.length, TOOL_RESULT_CHAR_LIMIT) });
      return text.length <= TOOL_RESULT_CHAR_LIMIT ? part : { ...part, output: { type: 'text' as const,
        value: `${text.slice(0, TOOL_RESULT_CHAR_LIMIT)}\n[Tool result truncated: it was ${text.length} characters long.]` } };
    }) });
    let total = kept.reduce((sum, result) => sum + result.size, 0);
    if (total <= CONTEXT_CHAR_BUDGET) return next;
    // Always keep the newest result: the model has not read it yet.
    const before = cleared.size;
    for (const result of kept.slice(0, -1)) {
      if (total <= CONTEXT_CHAR_BUDGET / 2) break;
      cleared.add(result.id);
      total -= result.size;
    }
    return cleared.size === before ? next : compact(messages);
  };
  return compact;
}

/**
 * For adapters that would send a tool result's image as base64 text (Chat Completions): the result keeps its text and
 * the image follows in a user message, which every vision model accepts. Deterministic, so the cached prefix holds.
 */
function imagesAsUserMessages(messages: ModelMessage[]): ModelMessage[] {
  return messages.flatMap((message): ModelMessage[] => {
    if (message.role !== 'tool') return [message];
    const images: FilePart[] = [];
    const content = message.content.map(part => {
      if (part.type !== 'tool-result' || part.output.type !== 'content') return part;
      const files = part.output.value.flatMap(item => item.type === 'file' && item.mediaType.startsWith('image') ? [item] : []);
      if (!files.length) return part;
      images.push(...files.map(file => ({ type: 'file' as const, data: file.data, mediaType: file.mediaType })));
      const text = part.output.value.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n');
      return { ...part, output: { type: 'text' as const, value: `${text}\n[The image is in the next message.]` } };
    });
    return images.length ? [{ ...message, content }, { role: 'user', content: [{ type: 'text', text: 'Image from the tool result above.' }, ...images] }] : [message];
  });
}

/**
 * Tools marked `deferLoading` stay out of the request until `tool_search` finds them, once there are
 * more than a few. The SDK forgets what a generation found when it ends, and the loop starts a new one
 * after every approval pause and on a reply, so tools the conversation already found or called stay loaded.
 */
function withToolSearch(tools: Record<string, Tool>, messages: ModelMessage[]): Record<string, Tool> {
  if (Object.values(tools).filter(tool => tool.deferLoading).length <= DEFERRED_TOOLS_UP_FRONT) {
    return Object.fromEntries(Object.entries(tools).map(([name, tool]) => [name, { ...tool, deferLoading: false }]));
  }
  const found = new Set<string>();
  for (const message of messages) {
    if (typeof message.content === 'string') continue;
    for (const part of message.content) {
      if (part.type === 'tool-call') found.add(part.toolName);
      if (part.type !== 'tool-result' || part.toolName !== TOOL_SEARCH_TOOL || part.output.type !== 'json') continue;
      for (const tool of toolSearchOutputSchema.safeParse(part.output.value).data?.tools ?? []) found.add(tool.name);
    }
  }
  return {
    ...Object.fromEntries(Object.entries(tools).map(([name, tool]) => [name, found.has(name) ? { ...tool, deferLoading: false } : tool])),
    [TOOL_SEARCH_TOOL]: toolSearch(),
  };
}

export type AgentLoopResult = {
  text: string;
  /** The whole conversation, compacted. Pass it back as `messages` (plus a new user message) to continue. */
  messages: ModelMessage[];
  toolNames: string[];
  /** The steps before the answer: what the model said along the way and the tools it called. */
  steps: AgentStep[];
  stepLimitReached: boolean;
  /** The last step stopped at the model's output limit, so `text` may be cut off. */
  outputLimitReached: boolean;
};

/**
 * The agent run shared by desktop and iOS: stream model steps, pause for tool approvals, resume,
 * and stop within the step budget. Callers own tools, policy, UI and persistence.
 */
export async function runAgentLoop({ client, instructions, messages: initialMessages, tools, signal, maxSteps = AGENT_MAX_STEPS,
  onStatus, onSteps = () => {}, requestToolApproval, onStepEnd, onAudit }: {
  client: AgentModelClient;
  instructions: string;
  messages: ModelMessage[];
  tools: Record<string, Tool>;
  signal: AbortSignal;
  maxSteps?: number;
  onStatus(status: string): void;
  /** The run's steps so far, the last one live. The array keeps changing: read it before returning. */
  onSteps?(steps: AgentStep[]): void;
  requestToolApproval(request: { modelToolName: string; arguments: unknown }): Promise<ToolApprovalDecision>;
  onStepEnd?(step: { toolCalls: Array<{ toolName: string }>; warnings?: unknown[]; usage: LanguageModelUsage }): void;
  onAudit?(eventType: string, payload?: Record<string, unknown>): void;
}): Promise<AgentLoopResult> {
  const system: SystemModelMessage = { role: 'system', content: instructions, providerOptions: client.cacheMessageOptions };
  const messages = [...initialMessages];
  const stableTools = Object.fromEntries(Object.entries(tools).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
  const compact = createCompactor();
  const toolNames: string[] = [];
  const steps: AgentStep[] = [];
  let text = '';
  let usedSteps = 0;
  let outputLimitReached = false;

  while (true) {
    onStatus('Thinking...');
    const stepsBefore = usedSteps;
    const result = streamText({
      model: client.model,
      onError: () => undefined,
      instructions: system,
      messages,
      tools: withToolSearch(stableTools, messages),
      providerOptions: client.providerOptions,
      prepareStep: ({ messages: stepMessages, stepNumber }) => {
        const lastStep = stepsBefore + stepNumber + 1 >= maxSteps;
        const compacted = compact(lastStep ? [...stepMessages, WRAP_UP] : stepMessages);
        const prepared = client.toolResultImages ? compacted : imagesAsUserMessages(compacted);
        return {
          messages: client.prepareStep?.({ messages: prepared }).messages ?? prepared,
          // `none` keeps the tool definitions in the request, so the cached prefix survives the final step.
          ...(lastStep ? { toolChoice: 'none' as const } : {}),
        };
      },
      // A hung tool fails as a tool error the model can read; it does not end the run.
      timeout: { firstChunkMs: 180_000, chunkMs: 60_000, toolMs: 120_000 },
      stopWhen: isStepCount(maxSteps - usedSteps),
      abortSignal: signal,
      onStepEnd: step => {
        onStepEnd?.(step);
        if (step.toolCalls.length > 0) {
          onAudit?.('tool_requests', { toolCalls: step.toolCalls });
          onStatus(`Using ${step.toolCalls.map(call => humanizeName(parseModelToolName(String(call.toolName)).toolName)).join(', ')}`);
        } else {
          onStatus('Thinking...');
        }
      },
    });

    const consumed = await consumeStream(result, steps, onSteps);
    text = consumed.text;
    const modelSteps = await result.steps;
    usedSteps += modelSteps.length;
    outputLimitReached = modelSteps.at(-1)?.finishReason === 'length';
    for (const step of modelSteps) {
      toolNames.push(...step.toolCalls.map(call => String(call.toolName)));
      if (step.toolResults.length > 0) onAudit?.('tool_results', { toolResults: step.toolResults });
    }
    messages.push(...await result.responseMessages);
    // A model that ignores `toolChoice: none` on its final step still asks for tools; those are closed below.
    if (consumed.approvalRequests.length === 0 || usedSteps >= maxSteps) break;

    onAudit?.('tool_approval_requests', { approvalRequests: consumed.approvalRequests });
    const approvalResponses = [];
    // One at a time: each request is its own decision on screen.
    for (const request of consumed.approvalRequests) {
      const decision = await requestToolApproval({ modelToolName: request.toolCall.toolName, arguments: request.toolCall.input });
      approvalResponses.push({
        type: 'tool-approval-response' as const, approvalId: request.approvalId, approved: decision.approved,
        reason: decision.approved ? 'User approved tool execution.' : decision.message.trim() || 'User denied tool execution.',
      });
    }
    onAudit?.('tool_approval_responses_sent', { approvalResponses });
    messages.push({ role: 'tool', content: approvalResponses });
  }

  // The answer is the last step unless that step still asked for tools.
  const work = steps.at(-1)?.tools.length === 0 ? steps.slice(0, -1) : steps;
  return { text, messages: compact(closeUnansweredToolCalls(messages)), toolNames,
    steps: work.filter(step => step.text.trim() || step.tools.length > 0), stepLimitReached: usedSteps >= maxSteps, outputLimitReached };
}

/**
 * Gives every tool call the run left without a result a denied one. The SDK skips tools on a step that
 * ends at the output limit, and the step limit leaves approval requests unanswered; a reply that
 * carries an unanswered call fails with `MissingToolResultsError` before reaching the model.
 */
function closeUnansweredToolCalls(messages: ModelMessage[]): ModelMessage[] {
  const answered = new Set(messages.flatMap(message => message.role !== 'tool' ? []
    : message.content.flatMap(part => part.type === 'tool-result' ? [part.toolCallId] : [])));
  const unanswered = messages.flatMap(message => message.role !== 'assistant' || typeof message.content === 'string' ? []
    : message.content.filter((part): part is ToolCallPart => part.type === 'tool-call' && !part.providerExecuted && !answered.has(part.toolCallId)));
  if (unanswered.length === 0) return messages;
  return [...messages, { role: 'tool', content: unanswered.map(call => ({
    type: 'tool-result' as const, toolCallId: call.toolCallId, toolName: call.toolName,
    output: { type: 'execution-denied' as const, reason: 'The run ended before this tool could run.' },
  })) }];
}
