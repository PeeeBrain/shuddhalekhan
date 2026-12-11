import { appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

// A stand-in for agent-browser: `mcp` serves the tools over stdio; any other command is the CLI, which has nothing to
// report but counts its `close` calls beside the executable.
if (process.argv[2] !== 'mcp') {
  if (process.argv.includes('close')) appendFileSync(join(dirname(process.argv[1]!), 'cli-closes'), 'x');
  process.exit(0);
}

let url = 'about:blank';
let reads = 0;
let tabClosed = false;
const tools = ['snapshot', 'wait_for_text', 'tab_list', 'eval', 'open', 'back', 'click', 'fill', 'select', 'press', 'scroll', 'tab_new', 'tab_switch', 'get_url', 'close'];
const input = createInterface({ input: process.stdin });
input.on('line', line => {
  const { id, method, params } = JSON.parse(line) as { id?: number; method: string; params: { name: string; protocolVersion: string; arguments?: { url?: string; selector?: string } } };
  const send = (result: unknown) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  const reply = (text: string, data: unknown = null) => send({ content: [{ type: 'text', text }], structuredContent: { response: { data } } });
  if (method === 'initialize') {
    send({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } });
  } else if (method === 'tools/list') {
    send({ tools: tools.map(name => ({ name: `agent_browser_${name}`, inputSchema: { type: 'object' } })) });
  } else if (method === 'tools/call') {
    const name = params.name.replace('agent_browser_', '');
    if (name === 'open' || name === 'tab_new') url = params.arguments?.url ?? url;
    if (name === 'click' && params.arguments?.selector === '@e9') { url = 'https://example.com/redirects'; reads = 0; }
    // A click that closes its tab leaves no page to name.
    if (name === 'click' && params.arguments?.selector === '@e8') tabClosed = true;
    if (name === 'get_url' && tabClosed) { tabClosed = false; send({ content: [{ type: 'text', text: 'No page' }], isError: true }); }
    else if (name === 'get_url') reply(url, { url });
    // Redirects on its own when read the second time, while the agent waits on a site approval.
    if (name === 'get_url' && url.includes('/redirects') && ++reads > 1) url = 'https://evil.test/';
    else if (name === 'snapshot' && url.includes('/hang')) { /* a page read stuck in the helper */ }
    else if (name === 'snapshot') reply(`- heading "Page at ${url}" [ref=e1]`);
    else if (name === 'open' && url.includes('/slow')) send({ content: [{ type: 'text', text: "Timed out after 25000ms waiting for load state 'load'" }], isError: true });
    else if (name === 'click') reply(`Clicked ${params.arguments?.selector}`);
    else if (name === 'close' && url.includes('/close-fails')) send({ content: [{ type: 'text', text: 'Close failed' }], isError: true });
    // Slow like Chrome shutting down, so a session opened before it finishes would overlap it.
    else if (name === 'close') setTimeout(() => reply('Closed'), 300);
    else reply(JSON.stringify({ data: { url, lifecycle: { launched: true } }, success: true }));
  }
});
