import { runAgentLoop, type AgentStep } from '@shuddhalekhan/shared/agent-loop';
import { createAgentModel, type AgentFetch } from '@shuddhalekhan/shared/agent-model';
import { buildSystemPrompt, buildRuntimeContext } from '@shuddhalekhan/shared/agent-prompt';
import { humanizeName } from '@shuddhalekhan/shared/mcp';
import { APICallError, RetryError, dynamicTool, jsonSchema, type ModelMessage, type Tool } from 'ai';
import { z } from 'zod';
import { MCPConnection, jsonObjectSchema } from './mcp';
import { parseResponse, requestFailed, UNREACHABLE, type Fetch } from './network';
import { toolApprovalPolicy, type MobileSettings } from './settings';
import { chatGptEndpoint, chatGptError } from './chatgpt';
import { agentCredentialsReady } from './providers';
import { validateEndpoint } from './validation';

export type ToolApproval = { serverName: string; toolName: string; arguments: string };

/** A message written for the user. Every other error is replaced before display: it may quote a provider body. */
class AgentError extends Error {}

/**
 * Runs one command on the runtime shared with desktop. iOS adds only its own edges: the saved
 * endpoint and credentials policy, the MCP client, and the approval sheet.
 * `history` is the conversation being replied to; the result's `messages` continue it.
 */
export async function runAgent({ transcript, settings, signal, fetch, onStatus, approve, getChatGptAccessToken, history = [] }: {
  transcript: string; settings: MobileSettings; signal: AbortSignal; fetch: Fetch;
  onStatus: (status: string, completedSteps: number) => void;
  approve: (request: ToolApproval) => Promise<boolean>;
  getChatGptAccessToken?: () => Promise<string>;
  history?: ModelMessage[];
}): Promise<{ text: string; messages: ModelMessage[]; steps: AgentStep[] }> {
  if (!settings.agentEnabled) throw new Error('Enable Agent Mode in Settings first.');
  if (!transcript.trim()) throw new Error('Record a command first.');
  // Custom servers may run without a key even when a header mode is saved; hosted providers never do.
  const chatgpt = settings.agentProvider === 'chatgpt';
  if (!chatgpt && !agentCredentialsReady(settings)) throw new Error('Enter the agent provider API key in Settings.');
  if (chatgpt && !getChatGptAccessToken) throw new Error('Sign in with ChatGPT in Settings.');
  let completedSteps = 0;
  const status = (message: string) => onStatus(message, completedSteps);

  // Settings store the full request URL. Every model request goes to exactly that URL, whatever path the SDK builds.
  const endpoint = chatgpt ? chatGptEndpoint : settings.agentEndpoint;
  const modelFetch: AgentFetch = async (_input, init) => {
    try { validateEndpoint(endpoint, settings.allowInsecureHTTP); }
    catch (error) { throw new AgentError(error instanceof Error ? error.message : 'Check the agent endpoint URL.'); }
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    // Read the token per request: a long run can outlive one access token.
    if (chatgpt && getChatGptAccessToken) headers.authorization = `Bearer ${await getChatGptAccessToken()}`;
    try { return await fetch(endpoint, { ...init, headers, credentials: 'omit' }); }
    catch (error) {
      // An aborted request is the run's cancellation or the loop's timeout; anything else never reached the server.
      // Native fetch errors may contain credential-bearing URLs, so they are not passed on.
      if (init?.signal?.aborted) throw error;
      throw new AgentError(`Agent model endpoint: ${UNREACHABLE}`);
    }
  };
  const client = createAgentModel({
    kind: settings.agentProvider, baseUrl: endpoint, model: settings.agentModel, apiMode: chatgpt ? 'responses' : settings.agentApiMode,
    auth: chatgpt ? 'none' : settings.agentAuth, reasoning: settings.agentReasoning, cacheBreakpoints: settings.agentCache,
  }, { apiKey: settings.agentKey || undefined, fetch: modelFetch,
    // Routes the run's calls to one ChatGPT prompt cache; it only needs to be unique per run. Other providers get none, as before.
    ...(chatgpt ? { sessionId: `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}` } : {}) });

  const enabledServers = settings.mcpServers.filter(server => server.enabled);
  const connections = enabledServers.map(server => new MCPConnection(server, fetch, settings.allowInsecureHTTP));
  const approvals = new Map<string, { serverName: string; toolName: string }>();
  const tools: Record<string, Tool> = {};
  try {
    // Every enabled server connects at once. The first failure aborts the others; tools are numbered afterwards, in settings order.
    signal.throwIfAborted();
    const connecting = new AbortController();
    const abortConnecting = () => connecting.abort(signal.reason);
    signal.addEventListener('abort', abortConnecting, { once: true });
    const waiting = new Set(connections);
    // Names the first server in settings order that is still connecting.
    const announce = () => {
      const next = connections.find(connection => waiting.has(connection));
      if (next) status(`Connecting to ${next.server.name}…`);
    };
    // Holder, not a plain variable: TypeScript would narrow a `let` assigned only inside the callbacks to its initial value.
    const outcome: { failure?: { error: unknown } } = {};
    announce();
    const discovered = await Promise.all(connections.map(async connection => {
      try {
        const found = await connection.connect(connecting.signal);
        waiting.delete(connection);
        completedSteps++;
        announce();
        return { connection, tools: found };
      } catch (error) {
        // After a failure, the other connects end with our own abort; only the first real failure is reported.
        if (!signal.aborted && !outcome.failure) {
          // The MCP client's errors are already written for display.
          outcome.failure = { error: error instanceof Error ? new AgentError(`MCP server "${connection.server.name}": ${error.message}`) : error };
          connecting.abort();
        }
        return { connection, tools: [] };
      }
    }));
    signal.removeEventListener('abort', abortConnecting);
    signal.throwIfAborted();
    if (outcome.failure) throw outcome.failure.error;
    for (const [position, { connection, tools: found }] of discovered.entries()) {
      for (const [index, tool] of found.entries()) {
        const policy = toolApprovalPolicy(connection.server, tool.name);
        if (policy === 'disabled') continue;
        const name = `mcp_${position + 1}_${index}`;
        approvals.set(name, { serverName: connection.server.name, toolName: tool.name });
        tools[name] = dynamicTool({
          description: `${connection.server.name}: ${tool.name}. ${tool.description ?? ''}`,
          inputSchema: jsonSchema(tool.inputSchema),
          needsApproval: policy !== 'alwaysAllow',
          deferLoading: true,
          // A failed call is returned to the model as a tool error, so it can explain or try another way.
          execute: async input => {
            status(`Using ${humanizeName(tool.name)} from ${connection.server.name}…`);
            return connection.call(tool.name, parseResponse(jsonObjectSchema, input), signal);
          },
        });
      }
      if (approvals.size > 256) throw new AgentError('Too many enabled MCP tools (maximum 256).');
    }

    status('Waiting for the agent…');
    const result = await runAgentLoop({
      client, signal, tools,
      instructions: buildSystemPrompt(settings.customInstructions),
      messages: [...history, { role: 'user', content: `${buildRuntimeContext()}\n\n${transcript}` }],
      // The loop's own status names tools by their model-facing ids; iOS reports its own stages instead.
      onStatus: () => {},
      onStepEnd: () => { completedSteps++; status('Waiting for the agent…'); },
      requestToolApproval: async request => {
        const tool = approvals.get(request.modelToolName);
        if (!tool) return { approved: false, message: 'This tool is unavailable.' };
        status('Waiting for your tool approval…');
        const approved = await approve({ ...tool, arguments: JSON.stringify(request.arguments, null, 2) });
        signal.throwIfAborted();
        return approved ? { approved } : { approved, message: 'User denied tool execution.' };
      },
    });
    const text = result.outputLimitReached ? `${result.text.trim()}\n\n_The answer reached its length limit._` : result.text.trim();
    if (!text) throw new AgentError('The agent didn’t provide an answer.');
    status('Agent finished.');
    // Model-facing tool ids are positional; the user knows a tool by its MCP name.
    const steps = result.steps.map(step => ({ ...step, tools: step.tools.map(name => approvals.get(name)?.toolName ?? name) }));
    return { text, messages: result.messages, steps };
  } catch (error) {
    signal.throwIfAborted();
    throw displayError(error, chatgpt);
  } finally {
    await Promise.allSettled(connections.map(connection => connection.close()));
  }
}

function displayError(error: unknown, chatgpt: boolean): Error {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  if (cause instanceof AgentError) return cause;
  if (APICallError.isInstance(cause) && cause.statusCode) {
    if (!chatgpt) return new Error(`Agent model endpoint: ${requestFailed(cause.statusCode)}`);
    let body: unknown = null;
    try { body = JSON.parse(cause.responseBody ?? ''); } catch { /* The status alone still picks a message. */ }
    const rejection = z.object({ error: z.object({ code: z.string().optional() }) }).safeParse(body);
    return new Error(chatGptError(cause.statusCode, rejection.success ? rejection.data.error.code : undefined));
  }
  // The user's own cancellation was rethrown above, so an abort here is the loop's stalled-stream timeout.
  if (cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError')) return new Error('Agent model endpoint: The endpoint stopped responding. The request timed out.');
  return new Error('Agent model endpoint: The agent could not complete the response. Try again.');
}
