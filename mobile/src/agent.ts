import { runAgentLoop, type AgentStep } from '@shuddhalekhan/shared/agent-loop';
import { createAgentModel, type AgentFetch } from '@shuddhalekhan/shared/agent-model';
import { buildSystemPrompt, buildRuntimeContext } from '@shuddhalekhan/shared/agent-prompt';
import { humanizeName } from '@shuddhalekhan/shared/mcp';
import { APICallError, RetryError, dynamicTool, jsonSchema, type ModelMessage, type Tool } from 'ai';
import { z } from 'zod';
import { MCPConnection, jsonObjectSchema, type MCPTool } from './mcp';
import { parseResponse, requestFailed, UNREACHABLE, type Fetch } from './network';
import { toolApprovalPolicy, type MCPServerSettings, type MobileSettings } from './settings';
import { chatGptEndpoint, chatGptError } from './chatgpt';
import { agentCredentialsReady } from './providers';
import { validateEndpoint } from './validation';

/** Endpoints that do not parse group alone; their connect reports the error as before. */
function originOf(endpoint: string): string {
  try { return new URL(endpoint).origin; }
  catch { return endpoint; }
}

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

  const approvals = new Map<string, { serverName: string; toolName: string }>();
  const tools: Record<string, Tool> = {};
  // Every enabled server starts connecting at once. Results are still read in settings order below, so the server
  // blamed for a failure and the 256-tool limit come out as they did when servers connected one at a time.
  const connecting = new AbortController();
  const abortConnecting = () => connecting.abort(signal.reason);
  let servers: Array<{ server: MCPServerSettings; connection: MCPConnection; attempt: Promise<MCPTool[]> }> = [];
  try {
    signal.throwIfAborted();
    signal.addEventListener('abort', abortConnecting, { once: true });
    // Servers on one origin connect one after another: a gateway behind several servers may allow only a request or two
    // at a time. Different origins still connect together. A predecessor's outcome never blocks its successor, and an
    // aborted run makes every queued connect fail without a request.
    const lastOnOrigin = new Map<string, Promise<unknown>>();
    servers = settings.mcpServers.filter(server => server.enabled).map(server => {
      const connection = new MCPConnection(server, fetch, settings.allowInsecureHTTP);
      const origin = originOf(server.endpoint);
      const previous = lastOnOrigin.get(origin) ?? Promise.resolve();
      const attempt = previous.then(() => connection.connect(connecting.signal)).then(discovered => { completedSteps++; return discovered; });
      lastOnOrigin.set(origin, attempt.catch(() => {}));
      // A failure is thrown when the loop reaches its server; until then it must not count as unhandled.
      attempt.catch(() => {});
      return { server, connection, attempt };
    });
    for (const [position, { server, connection, attempt }] of servers.entries()) {
      signal.throwIfAborted();
      status(`Connecting to ${server.name}…`);
      let discovered;
      try { discovered = await attempt; }
      catch (error) {
        if (signal.aborted || !(error instanceof Error)) throw error;
        // The MCP client's errors are already written for display.
        throw new AgentError(`MCP server "${server.name}": ${error.message}`);
      }
      for (const [index, tool] of discovered.entries()) {
        const policy = toolApprovalPolicy(server, tool.name);
        if (policy === 'disabled') continue;
        const name = `mcp_${position + 1}_${index}`;
        approvals.set(name, { serverName: server.name, toolName: tool.name });
        tools[name] = dynamicTool({
          description: `${server.name}: ${tool.name}. ${tool.description ?? ''}`,
          inputSchema: jsonSchema(tool.inputSchema),
          needsApproval: policy !== 'alwaysAllow',
          deferLoading: true,
          // A failed call is returned to the model as a tool error, so it can explain or try another way.
          execute: async input => {
            status(`Using ${humanizeName(tool.name)} from ${server.name}…`);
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
    // Connects still running end before any session closes, so a session id received late is still deleted.
    signal.removeEventListener('abort', abortConnecting);
    connecting.abort();
    await Promise.allSettled(servers.map(({ attempt }) => attempt));
    // Closes follow the same per-origin order as connects, so one origin never sees two requests at once.
    const closingOnOrigin = new Map<string, Promise<void>>();
    for (const { server, connection } of servers) {
      const origin = originOf(server.endpoint);
      closingOnOrigin.set(origin, (closingOnOrigin.get(origin) ?? Promise.resolve()).then(() => connection.close()));
    }
    await Promise.allSettled(closingOnOrigin.values());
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
